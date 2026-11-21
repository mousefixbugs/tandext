import https from "node:https";
import { z } from "zod";
import { analyzeText, MAX_CHARACTERS } from "./text-tools";

const textSchema = z.string().min(1).max(MAX_CHARACTERS).refine(value => value.trim().length > 0);
const detectionSchema = z.object({ text: textSchema });
const rewriteSchema = detectionSchema.extend({ tone: z.enum(["Natural", "Casual", "Academic"]) });

const geminiResponse = z.object({
  candidates: z.array(
    z.object({
      content: z.object({
        parts: z.array(z.object({ text: z.string().optional() })),
      }).optional(),
    })
  ).optional(),
});

const groqResponse = z.object({
  choices: z.array(
    z.object({
      message: z.object({ content: z.string().optional() }).optional(),
    })
  ).optional(),
});

const sentenceEvalSchema = z.object({
  text: z.string(),
  aiScore: z.number().min(0).max(100),
  note: z.string(),
});

const aiJudgeSchema = z.object({
  aiScore: z.number().min(0).max(100),
  summary: z.string(),
  sentences: z.array(sentenceEvalSchema).optional(),
});

const GEMINI_HOST = ["generativelanguage", "googleapis", "com"].join(".");
const GROQ_HOST = ["api", "groq", "com"].join(".");

type Tone = "Natural" | "Casual" | "Academic";

/* ------------------------------------------------------------------ */
/*  AI SENTENCE-PATTERN LIBRARY                                        */
/*  One shared engine: the detector uses it to find patterns, and the  */
/*  humanizer uses the same findings to know exactly what to fix.      */
/* ------------------------------------------------------------------ */

interface AiPattern {
  id: string;
  label: string;
  weight: number;
  fix: string;
  tests: RegExp[];
}

const AI_PATTERNS: AiPattern[] = [
  {
    id: "negation-contrast",
    label: "\"Not just X, but Y\" contrast frame",
    weight: 34,
    fix: "Drop the deny-then-correct frame. State the real point directly in one plain sentence.",
    tests: [
      /\bnot\s+(?:just|only|merely|simply)\b/i,
      /\b(?:isn['’]t|is not|aren['’]t|are not|wasn['’]t|was not|doesn['’]t|does not)\s+(?:just|only|merely|simply)\b/i,
      /\bmore than (?:just\s+)?(?:a|an)\b[^.!?]{2,40}[,;—-]\s*(?:it['’]s|they['’]re|it is)\b/i,
      /\b(?:it|this|that)(?:['’]s| is)\s+not\s+(?:about|a|an|the)\b[^.!?]{2,60}[,;—-]\s*(?:it['’]s|but|rather|this is|that['’]s)\b/i,
    ],
  },
  {
    id: "throat-clearing-opener",
    label: "Generic scene-setting opener",
    weight: 30,
    fix: "Delete the scene-setting opener and start with the actual claim or a concrete detail.",
    tests: [
      /^(?:in today['’]s|in the (?:modern|current|digital|ever|rapidly|fast)|in an? (?:era|age|world|increasingly|ever)|in the (?:world|realm|age|era|landscape) of|in recent years|over the (?:past|last) (?:few )?(?:years|decades)|as (?:technology|society|the world|we)\b[^,]{0,60}(?:evolves?|continues?|advances?|grows?|moves?|navigates?)|when it comes to)\b/i,
    ],
  },
  {
    id: "empty-signpost",
    label: "Empty signpost (\"it is important to note…\")",
    weight: 26,
    fix: "Cut the signpost phrase and say the point itself. If it matters, the sentence should show why.",
    tests: [
      /\b(?:it['’]s|it is)\s+(?:important|worth|essential|crucial|vital|imperative|necessary|critical)\s+(?:to|that)\b/i,
      /\b(?:it['’]s|it is)\s+(?:worth|important)\s+(?:noting|mentioning|remembering|recognizing)\b/i,
      /\bneedless to say\b/i,
      /\bit goes without saying\b/i,
      /\b(?:one|we)\s+(?:must|should)\s+(?:remember|note|recognize|acknowledge)\b/i,
    ],
  },
  {
    id: "announce-structure",
    label: "Announces what the text will do",
    weight: 22,
    fix: "Skip the announcement and just do the thing. No \"this article explores\" or \"let's dive in\".",
    tests: [
      /^(?:let['’]s|here['’]s (?:what|how|why|a look)|this (?:article|essay|post|guide|paper|section|report) (?:will|aims|explores|examines|discusses|delves|looks)|in this (?:article|essay|post|guide|paper|section))/i,
    ],
  },
  {
    id: "additive-transition",
    label: "Formal additive transition",
    weight: 28,
    fix: "Remove the stiff transition. Let the sentence follow on naturally, or use a plain connector like 'and' or 'also'.",
    tests: [
      /^(?:furthermore|moreover|additionally|in addition|what['’]s more|besides|likewise|similarly)\b/i,
      /\bequally important is\b/i,
    ],
  },
  {
    id: "summary-opener",
    label: "Summary / wrap-up opener",
    weight: 26,
    fix: "Delete the wrap-up opener. Don't restate the point; end on something specific or stop earlier.",
    tests: [
      /^(?:in conclusion|in summary|to summari[sz]e|to sum up|in essence|essentially|ultimately|overall|all in all|at the end of the day|looking (?:ahead|forward)|moving forward|going forward|the future of\b|as we (?:move|look|navigate)\b)/i,
    ],
  },
  {
    id: "causal-transition",
    label: "Textbook causal transition",
    weight: 14,
    fix: "Replace the formal causal transition with 'so' or fold the cause into the sentence.",
    tests: [/^(?:therefore|thus|hence|consequently|subsequently|as a result|accordingly)\b/i],
  },
  {
    id: "mild-transition",
    label: "Stock transition word",
    weight: 10,
    fix: "Try dropping the transition word; the contrast or emphasis usually works without it.",
    tests: [/^(?:however|meanwhile|nevertheless|nonetheless|conversely|importantly|notably|indeed|crucially)\b/i],
  },
  {
    id: "significance-inflation",
    label: "Inflated significance claim",
    weight: 32,
    fix: "Replace the grand claim about importance with a specific, concrete statement of what actually happens or why it matters.",
    tests: [
      /\b(?:play|plays|played|playing)\s+an?\s+(?:\w+\s+)?role\b/i,
      /\b(?:is|are|stands?|serves?|served)\s+(?:as\s+)?an?\s+(?:\w+\s+)?(?:testament|reminder|beacon|cornerstone|catalyst|pillar)\b/i,
      /\b(?:underscor|highlight|emphasi[sz]|showcas|illustrat|exemplif|reinforc)(?:es|ed|ing)\s+(?:the|its|their|how)\b[^.!?]{0,40}\b(?:importance|need|significance|value|potential|necessity|role|power)\b/i,
      /\bshed(?:s|ding)?\s+light\s+on\b/i,
      /\bpav(?:e|es|ed|ing)\s+the\s+way\b/i,
      /\b(?:a|the)\s+(?:growing|rising|increasing)\s+(?:need|demand|importance)\b/i,
    ],
  },
  {
    id: "participial-tail",
    label: "Trailing \"-ing\" commentary clause",
    weight: 24,
    fix: "Split the trailing -ing clause into its own short sentence, or cut it if it only comments on the first half.",
    tests: [
      /,\s+(?:\w+ly\s+)?(?:ensuring|highlighting|underscoring|showcasing|enabling|allowing|fostering|promoting|reflecting|demonstrating|illustrating|emphasi[sz]ing|contributing|paving|making it|empowering|driving|reinforcing|enhancing|facilitating|leading to|resulting in|helping to)\b[^.!?]{8,}/i,
    ],
  },
  {
    id: "by-gerund-opener",
    label: "\"By doing X, …\" opener",
    weight: 20,
    fix: "Flip the sentence: put the subject and verb first, and move the 'by…' idea after it or into its own sentence.",
    tests: [/^by\s+\w+ing\b[^,]{3,90},/i],
  },
  {
    id: "whether-frame",
    label: "\"Whether you're A or B\" frame",
    weight: 26,
    fix: "Drop the 'whether you're…or…' frame and speak to one concrete case.",
    tests: [/\bwhether\s+(?:you(?:['’]re| are|['’]ve)|it['’]s|it is|your)\b[^.!?]{0,80}\bor\b/i],
  },
  {
    id: "hedge-stack",
    label: "Stacked hedging",
    weight: 18,
    fix: "Commit to one clear claim. Remove stacked hedges like 'can potentially' or 'it could be argued'.",
    tests: [
      /\b(?:may|might|can|could)\s+(?:potentially|possibly|also potentially)\b/i,
      /\b(?:it|this)\s+(?:can|could|may|might)\s+be\s+(?:argued|said|seen|considered|viewed)\b/i,
    ],
  },
  {
    id: "wordy-nominal",
    label: "Wordy / nominalised phrasing",
    weight: 14,
    fix: "Use a plain verb instead of the noun-heavy phrase (e.g. 'use' not 'the utilisation of', 'to' not 'in order to').",
    tests: [
      /\b(?:the\s+)?(?:implementation|utili[sz]ation|facilitation|optimi[sz]ation|establishment|incorporation|integration)\s+of\b/i,
      /\bin order to\b/i,
      /\bdue to the fact that\b/i,
      /\ba\s+(?:wide|broad|diverse|vast)\s+(?:range|array|variety|spectrum)\s+of\b/i,
      /\bin the context of\b/i,
      /\bwith regard(?:s)? to\b/i,
      /\bit is (?:evident|clear|apparent|undeniable) that\b/i,
    ],
  },
  {
    id: "this-abstract",
    label: "\"This [verb]s…\" abstract follow-up",
    weight: 18,
    fix: "Name the real subject instead of a vague 'This', and use a concrete verb.",
    tests: [/^this\s+(?:\w+\s+)?(?:ensures|allows|enables|highlights|demonstrates|underscores|reflects|represents|fosters|facilitates|empowers)\b/i],
  },
  {
    id: "tricolon",
    label: "Rule-of-three list",
    weight: 12,
    fix: "Use two items, or four, or just the one that matters. Avoid the neat triple.",
    tests: [
      /\b[\w-]+,\s+[\w-]+,\s+(?:and|or)\s+[\w-]+\b/i,
      /\b[\w-]+\s[\w-]+,\s+[\w-]+\s[\w-]+,\s+(?:and|or)\s+[\w-]+\s[\w-]+\b/i,
    ],
  },
  {
    id: "stock-idiom",
    label: "Stock idiom / stacked metaphor",
    weight: 18,
    fix: "Replace the idiom with a plain, literal statement. Don't stack metaphors.",
    tests: [
      /\b(?:move the needle|sweat equity|take (?:it|things) to the next level|low-hanging fruit|think outside the box|hit the ground running|heavy lifting|ahead of the curve|on the same page|get the ball rolling|silver bullet|wake-up call|perfect storm|paradigm shift|bread and butter|nuts and bolts|tip of the iceberg|double down|roll up (?:our|your|their) sleeves|game plan|reap the (?:rewards|benefits|dividends)|see the dividends|betting on|bet on|ditch the|knack for|rock-solid|level up)\b/i,
    ],
  },
  {
    id: "em-dash",
    label: "Em dash aside",
    weight: 14,
    fix: "Replace the em dash with a comma, a period, or parentheses.",
    tests: [/—/],
  },
  {
    id: "from-to-sweep",
    label: "\"From X to Y\" sweep",
    weight: 10,
    fix: "Name the one or two specific cases instead of sweeping 'from X to Y'.",
    tests: [/\bfrom\s+[a-z-]+(?:\s+[a-z-]+){0,3}\s+to\s+[a-z-]+(?:\s+[a-z-]+){0,3}\s*(?:,|and\b)/i],
  },
];

const PATTERN_BY_ID = new Map(AI_PATTERNS.map(p => [p.id, p]));

const AI_VOCAB_SOURCES = [
  "delv(?:e|es|ed|ing)", "tapestry", "testament", "crucial", "vital", "pivotal", "paramount", "imperative",
  "realm", "landscape", "foster(?:s|ed|ing)?", "leverag(?:e|es|ed|ing)", "holistic", "underscor(?:e|es|ed|ing)",
  "transformative", "ever-evolving", "rapidly (?:evolving|emerging|changing)", "paving the way", "beacon",
  "navigating the complexities", "seamless(?:ly)?", "myriad", "plethora", "synerg(?:y|ies)", "game[- ]changer",
  "cutting-edge", "utili[sz](?:e|es|ed|ing|ation)", "facilitat(?:e|es|ed|ing)", "comprehensive", "robust",
  "streamlin(?:e|es|ed|ing)", "empower(?:s|ed|ing|ment)?", "enhanc(?:e|es|ed|ing)", "multifaceted", "intricate",
  "embark(?:s|ed|ing)?", "unlock(?:s|ed|ing)?", "elevat(?:e|es|ed|ing)", "harness(?:es|ed|ing)?",
  "groundbreaking", "revolutioni[sz](?:e|es|ed|ing)", "bolster(?:s|ed|ing)?", "garner(?:s|ed|ing)?",
  "meticulous(?:ly)?", "commendable", "pertinent", "noteworthy", "bustling", "vibrant", "interplay",
  "underpin(?:s|ned|ning)?", "cornerstone", "spearhead(?:s|ed|ing)?", "at its core", "double-edged sword",
  "moral compass", "fledgling innovators", "erode trust", "in today['’]s fast-paced", "ecosystem",
];
const AI_VOCAB_RE = new RegExp("\\b(?:" + AI_VOCAB_SOURCES.join("|") + ")\\b", "gi");

function findVocab(sentence: string): string[] {
  const found = new Set<string>();
  for (const m of sentence.matchAll(AI_VOCAB_RE)) found.add(m[0].toLowerCase());
  return [...found];
}

const FLAG_THRESHOLD = 55;
const HUMANIZE_FLAG_THRESHOLD = 45;
const MIN_COVERAGE = 0.5;
const GOOD_COVERAGE = 0.6;

/* ------------------------------------------------------------------ */
/*  Types & helpers                                                    */
/* ------------------------------------------------------------------ */

interface DetectionPayload {
  ai: number;
  human: number;
  verdict: string;
  source: string;
  sentences: Array<{ text: string; ai: number; note: string; patterns?: string[]; fix?: string }>;
  [key: string]: unknown;
}

const detectCache = new Map<string, DetectionPayload>();

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function deterministicHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2147483646;
}

function postJson(
  hostname: string,
  path: string,
  headers: Record<string, string>,
  payload: unknown,
  timeoutMs = 30000
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = https.request(
      {
        hostname,
        port: 443,
        path,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
          ...headers,
        },
        timeout: timeoutMs,
      },
      res => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", chunk => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode ?? 500, body }));
      }
    );
    req.on("timeout", () => { req.destroy(new Error("Request timed out")); });
    req.on("error", err => reject(err));
    req.write(data);
    req.end();
  });
}

async function readBody(request: Request) {
  if (request.method !== "POST") return json({ error: "Use POST for this endpoint." }, 405);
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return json({ error: "Cross-origin requests are not allowed." }, 403);
  if (!request.headers.get("content-type")?.includes("application/json")) return json({ error: "Send a JSON request." }, 415);
  const raw = await request.text();
  if (raw.length > 40000) return json({ error: "Request is too large." }, 413);
  try { return JSON.parse(raw) as unknown; } catch { return json({ error: "Invalid JSON." }, 400); }
}

function countWords(text: string): number {
  const matches = text.trim().match(/\S+/g);
  return matches ? matches.length : 0;
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])["'”’)]?\s+(?=[A-Z0-9"“'‘(])/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
}

function normalizeForMatch(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/* ------------------------------------------------------------------ */
/*  Sentence-level pattern analysis                                    */
/* ------------------------------------------------------------------ */

interface SentenceAnalysis {
  text: string;
  ai: number;
  words: number;
  patterns: string[];
  vocab: string[];
  notes: string[];
  fixes: string[];
  patternWeight: number;
}

function analyzeSentences(text: string): SentenceAnalysis[] {
  const sentences = splitSentences(text);

  const analyses: SentenceAnalysis[] = sentences.map(s => {
    const words = (s.match(/\S+/g) ?? []).length;
    const hits = AI_PATTERNS.filter(p => p.tests.some(t => t.test(s)));
    const vocab = findVocab(s);
    const patternWeight = Math.min(60, hits.reduce((acc, p) => acc + p.weight, 0));

    let ai = 28 + patternWeight;
    if (vocab.length > 0) ai += Math.min(34, 14 + 8 * (vocab.length - 1));
    if (/\b[a-zA-Z]+['’](?:t|s|re|ve|ll|d|m)\b/.test(s)) ai -= 8;
    if (words >= 15 && words <= 30) ai += 5;
    if (words <= 7) ai -= 10;
    if (/\d/.test(s)) ai -= 4;
    if (/^(?:and|but|so|or)\b/i.test(s)) ai -= 8;
    if (/\?$/.test(s)) ai -= 6;
    if (/!$/.test(s)) ai -= 4;

    const notes = hits.map(h => h.label);
    if (vocab.length > 0) notes.push("AI-favoured words: " + vocab.slice(0, 4).join(", "));
    const fixes = hits.map(h => h.fix);
    if (vocab.length > 0) fixes.push("Replace these words with plain everyday ones: " + vocab.slice(0, 5).join(", ") + ".");

    return {
      text: s,
      ai,
      words,
      patterns: hits.map(h => h.id),
      vocab,
      notes,
      fixes,
      patternWeight,
    };
  });

  // Rhythm: three or more evenly sized sentences in a row read as machine-made
  let i = 0;
  while (i < analyses.length) {
    if (analyses[i].words >= 14 && analyses[i].words <= 28) {
      let j = i;
      while (j + 1 < analyses.length && analyses[j + 1].words >= 14 && analyses[j + 1].words <= 28) j++;
      if (j - i + 1 >= 3) {
        for (let k = i; k <= j; k++) {
          analyses[k].ai += 7;
          analyses[k].patterns.push("even-rhythm");
          analyses[k].notes.push("Part of a run of evenly sized sentences");
          analyses[k].fixes.push("Break the even rhythm: make this sentence much shorter (4-8 words) or fold it into a longer one.");
        }
      }
      i = j + 1;
    } else {
      i++;
    }
  }

  // Repeated openers
  for (let k = 1; k < analyses.length; k++) {
    const a = (analyses[k - 1].text.match(/^[A-Za-z']+/)?.[0] ?? "").toLowerCase();
    const b = (analyses[k].text.match(/^[A-Za-z']+/)?.[0] ?? "").toLowerCase();
    if (a && a === b && analyses[k].words > 6) {
      analyses[k].ai += 6;
      analyses[k].patterns.push("repeated-opener");
      analyses[k].notes.push("Starts with the same word as the previous sentence");
      analyses[k].fixes.push("Start this sentence differently from the one before it.");
    }
  }

  for (const a of analyses) a.ai = Math.max(3, Math.min(97, Math.round(a.ai)));
  return analyses;
}

/* ------------------------------------------------------------------ */
/*  Document-level stylometric profile                                 */
/* ------------------------------------------------------------------ */

interface StylometricStats {
  aiScore: number;
  cv: number;
  clicheCount: number;
  foundCliches: string[];
  contractionRate: number;
  openerDiversity: number;
  tricolonCount: number;
  wordCount: number;
  sentenceCount: number;
  patternLoad: number;
  flaggedRatio: number;
  rhythmRuns: number;
  abstractRate: number;
  avgWordLen: number;
  passiveRate: number;
  sentenceAnalyses: SentenceAnalysis[];
  patternCounts: Record<string, number>;
}

function computeStylometricProfile(text: string): StylometricStats {
  const words = text.trim().match(/[a-zA-Z0-9'’-]+/g) ?? [];
  const wordCount = Math.max(1, words.length);
  const analyses = analyzeSentences(text);
  const sentenceCount = analyses.length;
  const lengths = analyses.map(s => Math.max(1, s.words));

  const mean = lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length);
  const variance = lengths.reduce((acc, len) => acc + Math.pow(len - mean, 2), 0) / Math.max(1, lengths.length);
  const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;

  const vocabSet = new Set<string>();
  const patternCounts: Record<string, number> = {};
  let patternLoad = 0;
  let rhythmSentences = 0;
  for (const a of analyses) {
    a.vocab.forEach(v => vocabSet.add(v));
    patternLoad += a.patternWeight;
    for (const p of a.patterns) patternCounts[p] = (patternCounts[p] ?? 0) + 1;
    if (a.patterns.includes("even-rhythm")) rhythmSentences++;
  }
  const foundCliches = [...vocabSet];
  const clicheCount = foundCliches.length;
  const rhythmRuns = Math.floor(rhythmSentences / 3);

  const contractions = text.match(/\b[a-zA-Z]+['’](t|s|re|ve|ll|d|m)\b/gi) ?? [];
  const contractionRate = (contractions.length / wordCount) * 100;

  const openers = analyses.map(s => (s.text.match(/^[a-zA-Z]+/)?.[0] ?? "").toLowerCase()).filter(Boolean);
  const openerDiversity = openers.length > 0 ? new Set(openers).size / openers.length : 1;
  const tricolonCount = patternCounts["tricolon"] ?? 0;
  const wordList = words.map(w => w.replace(/^['’-]+|['’-]+$/g, "")).filter(Boolean);
  const abstractNouns = wordList.filter(w => w.length > 6 && /(?:tion|sion|ment|ness|ity|ance|ence)s?$/i.test(w)).length;
  const abstractRate = (abstractNouns / wordCount) * 100;
  const avgWordLen = wordList.length > 0 ? wordList.reduce((a, w) => a + w.length, 0) / wordList.length : 0;
  const passiveCount = analyses.filter(a => /\b(?:is|are|was|were|been|being|be)\s+(?:\w+ly\s+)?\w+(?:ed|en)\b/i.test(a.text)).length;
  const passiveRate = sentenceCount > 0 ? passiveCount / sentenceCount : 0;
  const flaggedRatio = sentenceCount > 0 ? analyses.filter(a => a.ai >= FLAG_THRESHOLD).length / sentenceCount : 0;

  let score = 50;

  // 1. Burstiness (only meaningful with enough sentences)
  if (sentenceCount >= 4) {
    if (cv < 0.22) score += 24;
    else if (cv < 0.30) score += 15;
    else if (cv < 0.38) score += 4;
    else if (cv >= 0.52) score -= 26;
    else if (cv >= 0.42) score -= 18;
    else score -= 9;
  }

  // 2. Sentence-pattern load (average weight of patterns per sentence)
  const density = patternLoad / Math.max(1, sentenceCount);
  score += Math.min(40, density * 1.6);

  // 3. AI vocabulary
  score += Math.min(30, clicheCount * 7);
  if (clicheCount === 0 && patternLoad === 0) score -= 12;

  // 4. Rhythm runs
  score += Math.min(14, rhythmRuns * 5);

  // 5. Contractions
  if (contractionRate < 0.35 && wordCount >= 35) score += 10;
  else if (contractionRate >= 2.2) score -= 14;
  else if (contractionRate >= 1.1) score -= 8;

  // 6. Opener variety
  if (openerDiversity < 0.65 && sentenceCount >= 4) score += 10;
  else if (openerDiversity >= 0.88 && sentenceCount >= 4) score -= 6;

  // 7. Texture: abstract-noun density, long words, passive voice (typical of machine prose)
  if (wordCount >= 40) {
    if (abstractRate >= 10) score += 8;
    else if (abstractRate >= 7) score += 4;
    else if (abstractRate <= 4) score -= 4;
    if (avgWordLen >= 5.4) score += 6;
    else if (avgWordLen <= 4.4) score -= 6;
    if (passiveRate >= 0.35) score += 5;
  }

  // Short texts: pull toward the middle, there isn't enough evidence
  if (wordCount < 25) score = 50 + (score - 50) * 0.7;

  return {
    aiScore: Math.max(4, Math.min(98, Math.round(score))),
    cv: Number(cv.toFixed(3)),
    clicheCount,
    foundCliches,
    contractionRate: Number(contractionRate.toFixed(2)),
    openerDiversity: Number(openerDiversity.toFixed(2)),
    tricolonCount,
    wordCount,
    sentenceCount,
    patternLoad,
    flaggedRatio: Number(flaggedRatio.toFixed(2)),
    rhythmRuns,
    abstractRate: Number(abstractRate.toFixed(1)),
    avgWordLen: Number(avgWordLen.toFixed(2)),
    passiveRate: Number(passiveRate.toFixed(2)),
    sentenceAnalyses: analyses,
    patternCounts,
  };
}

function patternSummary(counts: Record<string, number>) {
  return Object.entries(counts)
    .map(([id, count]) => ({
      id,
      count,
      label: PATTERN_BY_ID.get(id)?.label ??
        (id === "even-rhythm" ? "Evenly sized sentence run" : id === "repeated-opener" ? "Repeated sentence opener" : id),
    }))
    .sort((a, b) => b.count - a.count);
}

/* ------------------------------------------------------------------ */
/*  Deterministic humanizer (safe, grammar-aware rewrites)             */
/* ------------------------------------------------------------------ */

function matchCase(original: string, replacement: string): string {
  if (!replacement || !original) return replacement;
  const c = original[0];
  if (c !== c.toLowerCase() && c === c.toUpperCase()) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
}

const LOWERABLE = new Set([
  "the", "this", "these", "those", "it", "its", "they", "their", "we", "our", "you", "your", "he", "she", "there",
  "a", "an", "as", "in", "with", "for", "when", "if", "many", "some", "most", "such", "to", "by", "one", "each",
  "every", "people", "what", "how", "why", "while", "although", "from", "on", "at", "both", "all", "any", "no",
  "not", "more", "less", "even", "still", "just", "here", "that", "teams", "companies", "users", "students",
]);

function lowerIfCommon(word: string): string {
  return LOWERABLE.has(word.toLowerCase()) && word !== "I" ? word[0].toLowerCase() + word.slice(1) : word;
}

const BOUNDARY = "(^|[.!?][\"'”’)]?\\s+|\\n+\\s*)";

function rewriteOpeners(text: string, tone: Tone): string {
  let out = text;

  // Scene-setting openers: strip entirely
  out = out.replace(
    new RegExp(BOUNDARY + "In (?:today['’]s|the modern|the current|the digital|an increasingly|an ever|the ever-evolving|a rapidly)[^,.]{0,60},\\s+([A-Za-z])", "g"),
    (_m, pre: string, ch: string) => pre + ch.toUpperCase()
  );

  // Empty signposts: strip
  out = out.replace(
    new RegExp(BOUNDARY + "(?:It(?:['’]s| is) (?:important|worth|essential)\\s+(?:to note|noting|to mention|mentioning|to remember|remembering)\\s*(?:that\\s+)?|Needless to say,?\\s+|It goes without saying (?:that\\s+)?)([A-Za-z])", "g"),
    (_m, pre: string, ch: string) => pre + ch.toUpperCase()
  );

  // Summary / filler openers: strip
  out = out.replace(
    new RegExp(BOUNDARY + "(?:In conclusion|In summary|To summari[sz]e|To sum up|In essence|Essentially|Ultimately|Overall|All in all|Importantly|Notably|Indeed|Crucially),?\\s+([A-Za-z])", "g"),
    (_m, pre: string, ch: string) => pre + ch.toUpperCase()
  );

  // Additive transitions: rotate plain connectors (strip for Academic)
  const additive = tone === "Academic" ? [""] : ["Also, ", "Plus, ", "On top of that, "];
  let ai = 0;
  out = out.replace(
    new RegExp(BOUNDARY + "(?:Furthermore|Moreover|Additionally|In addition|What['’]s more|Besides),\\s+([A-Za-z][A-Za-z'’-]*)", "g"),
    (_m, pre: string, word: string) => {
      const rep = additive[ai++ % additive.length];
      return rep ? pre + rep + lowerIfCommon(word) : pre + word[0].toUpperCase() + word.slice(1);
    }
  );

  if (tone !== "Academic") {
    out = out.replace(
      new RegExp(BOUNDARY + "(?:Therefore|Thus|Hence|Consequently|Subsequently|As a result|Accordingly),\\s+([A-Za-z][A-Za-z'’-]*)", "g"),
      (_m, pre: string, word: string) => pre + "So, " + lowerIfCommon(word)
    );
    out = out.replace(
      new RegExp(BOUNDARY + "(?:Nevertheless|Nonetheless),\\s+([A-Za-z][A-Za-z'’-]*)", "g"),
      (_m, pre: string, word: string) => pre + "Still, " + lowerIfCommon(word)
    );
  }

  // "It is crucial to ..." family
  out = out.replace(/\bIt(?:['’]s| is) (?:crucial|vital|essential|imperative|paramount) to\b/g, "We need to");
  out = out.replace(/\bit(?:['’]s| is) (?:crucial|vital|essential|imperative|paramount) to\b/g, "we need to");
  out = out.replace(/\bIt(?:['’]s| is) (?:crucial|vital|essential|imperative|paramount) that\b/g, "It matters that");
  out = out.replace(/\bit(?:['’]s| is) (?:crucial|vital|essential|imperative|paramount) that\b/g, "it matters that");

  return out;
}

const PHRASE_SWAPS: Array<[RegExp, string]> = [
  [/\b(?:is|stands|serves)(?: as)? a testament to\b/gi, "shows"],
  [/\b(?:are|stand|serve)(?: as)? a testament to\b/gi, "show"],
  [/\bplays an? (?:pivotal|crucial|vital|key|significant|important|critical) role in\b/gi, "matters for"],
  [/\bplayed an? (?:pivotal|crucial|vital|key|significant|important|critical) role in\b/gi, "mattered for"],
  [/\bplay an? (?:pivotal|crucial|vital|key|significant|important|critical) role in\b/gi, "matter for"],
  [/\bpaves the way for\b/gi, "opens the door to"],
  [/\bpaved the way for\b/gi, "opened the door to"],
  [/\bpaving the way for\b/gi, "opening the door to"],
  [/\bsheds light on\b/gi, "clarifies"],
  [/\bshed light on\b/gi, "clarify"],
  [/\bshedding light on\b/gi, "clarifying"],
  [/\bnavigating the complexities of\b/gi, "dealing with"],
  [/\bnavigate the complexities of\b/gi, "deal with"],
  [/\bdelves into\b/gi, "digs into"],
  [/\bdelved into\b/gi, "dug into"],
  [/\bdelving into\b/gi, "digging into"],
  [/\bdelve into\b/gi, "dig into"],
  [/\bdelve\b/gi, "dig"],
  [/\bin order to\b/gi, "to"],
  [/\bdue to the fact that\b/gi, "because"],
  [/\bin spite of the fact that\b/gi, "although"],
  [/\bat this point in time\b/gi, "now"],
  [/\ba (?:wide|broad|vast|diverse) (?:range|array|variety|spectrum) of\b/gi, "many"],
  [/\ba plethora of\b/gi, "plenty of"],
  [/\bplethora of\b/gi, "plenty of"],
  [/\ba myriad of\b/gi, "many"],
  [/\bmyriad\b/gi, "many"],
  [/\bthe utili[sz]ation of\b/gi, "the use of"],
  [/\butili[sz]ation of\b/gi, "use of"],
  [/\butili[sz]es\b/gi, "uses"],
  [/\butili[sz]ed\b/gi, "used"],
  [/\butili[sz]ing\b/gi, "using"],
  [/\butili[sz]e\b/gi, "use"],
  [/\bleverages\b/gi, "uses"],
  [/\bleveraged\b/gi, "used"],
  [/\bleveraging\b/gi, "using"],
  [/\bleverage\b/gi, "use"],
  [/\bfacilitates\b/gi, "helps"],
  [/\bfacilitated\b/gi, "helped"],
  [/\bfacilitating\b/gi, "helping"],
  [/\bfacilitate\b/gi, "help"],
  [/\bfosters\b/gi, "encourages"],
  [/\bfostered\b/gi, "encouraged"],
  [/\bfostering\b/gi, "encouraging"],
  [/\bfoster\b/gi, "encourage"],
  [/\bunderscores\b/gi, "shows"],
  [/\bunderscored\b/gi, "showed"],
  [/\bunderscoring\b/gi, "showing"],
  [/\bunderscore\b/gi, "show"],
  [/\bharnesses\b/gi, "uses"],
  [/\bharnessed\b/gi, "used"],
  [/\bharnessing\b/gi, "using"],
  [/\bharness\b/gi, "use"],
  [/\bstreamlines\b/gi, "simplifies"],
  [/\bstreamlined\b/gi, "simplified"],
  [/\bstreamlining\b/gi, "simplifying"],
  [/\bstreamline\b/gi, "simplify"],
  [/\bbolsters\b/gi, "strengthens"],
  [/\bbolstered\b/gi, "strengthened"],
  [/\bbolstering\b/gi, "strengthening"],
  [/\bbolster\b/gi, "strengthen"],
  [/\bgarners\b/gi, "gets"],
  [/\bgarnered\b/gi, "got"],
  [/\bgarnering\b/gi, "getting"],
  [/\bgarner\b/gi, "get"],
  [/\bcrucial\b/gi, "important"],
  [/\bvital\b/gi, "important"],
  [/\bpivotal\b/gi, "important"],
  [/\bparamount\b/gi, "essential"],
  [/\bimperative\b/gi, "necessary"],
  [/\btransformative\b/gi, "major"],
  [/\bever-evolving\b/gi, "changing"],
  [/\brapidly emerging\b/gi, "fast-growing"],
  [/\brapidly (?:evolving|changing)\b/gi, "fast-changing"],
  [/\bcutting-edge\b/gi, "modern"],
  [/\bgame[- ]changer\b/gi, "big shift"],
  [/\bgroundbreaking\b/gi, "new"],
  [/\bseamlessly\b/gi, "smoothly"],
  [/\bseamless\b/gi, "smooth"],
  [/\bcomprehensive\b/gi, "thorough"],
  [/\brobust\b/gi, "solid"],
  [/\bmultifaceted\b/gi, "complex"],
  [/\bholistic\b/gi, "broad"],
  [/\bmeticulously\b/gi, "carefully"],
  [/\bmeticulous\b/gi, "careful"],
  [/\blandscape\b/gi, "field"],
  [/\brealm of\b/gi, "area of"],
  [/\brealm\b/gi, "area"],
  [/\bnoteworthy\b/gi, "notable"],
];

function applyPhraseSwaps(text: string): string {
  let out = text;
  for (const [re, rep] of PHRASE_SWAPS) out = out.replace(re, m => matchCase(m, rep));
  // Article fix-ups after swaps
  out = out.replace(/\b(an) (changing|fast-changing|fast-growing|thorough|solid|smooth|modern|major|new|broad|careful|big|complex|full|simple)\b/gi,
    (_m, a: string, w: string) => (a[0] === "A" ? "A " : "a ") + w);
  out = out.replace(/\b(a) (important|essential|easy|open|opening|ongoing)\b/gi,
    (_m, a: string, w: string) => (a[0] === "A" ? "An " : "an ") + w);
  return out;
}

function applyContractions(text: string): string {
  const PUNCT = "(?!\\s*[.,;:!?])";
  const rules: Array<[RegExp, string]> = [
    [/\bdo not\b/gi, "don't"], [/\bdoes not\b/gi, "doesn't"], [/\bdid not\b/gi, "didn't"],
    [/\bcannot\b/gi, "can't"], [/\bcan not\b/gi, "can't"], [/\bwill not\b/gi, "won't"],
    [/\bwould not\b/gi, "wouldn't"], [/\bshould not\b/gi, "shouldn't"], [/\bcould not\b/gi, "couldn't"],
    [/\bis not\b/gi, "isn't"], [/\bare not\b/gi, "aren't"], [/\bwas not\b/gi, "wasn't"],
    [/\bwere not\b/gi, "weren't"], [/\bhave not\b/gi, "haven't"], [/\bhas not\b/gi, "hasn't"],
    [new RegExp("\\bit is\\b" + PUNCT, "gi"), "it's"],
    [new RegExp("\\bthat is\\b" + PUNCT, "gi"), "that's"],
    [new RegExp("\\bthere is\\b" + PUNCT, "gi"), "there's"],
    [new RegExp("\\bthey are\\b" + PUNCT, "gi"), "they're"],
    [new RegExp("\\bwe are\\b" + PUNCT, "gi"), "we're"],
    [new RegExp("\\byou are\\b" + PUNCT, "gi"), "you're"],
    [new RegExp("\\bI am\\b" + PUNCT, "g"), "I'm"],
  ];
  let out = text;
  for (const [re, rep] of rules) out = out.replace(re, m => matchCase(m, rep));
  return out;
}

// Break runs of evenly sized sentences by splitting one long, comma-free compound sentence
function reshapeRhythm(text: string): string {
  return text.split(/\n\s*\n+/).map(para => {
    const sentences = splitSentences(para);
    const lens = sentences.map(s => (s.match(/\S+/g) ?? []).length);
    const inRun = new Array<boolean>(sentences.length).fill(false);
    let i = 0;
    while (i < sentences.length) {
      if (lens[i] >= 14 && lens[i] <= 28) {
        let j = i;
        while (j + 1 < sentences.length && lens[j + 1] >= 14 && lens[j + 1] <= 28) j++;
        if (j - i + 1 >= 3) for (let k = i; k <= j; k++) inRun[k] = true;
        i = j + 1;
      } else i++;
    }
    const rebuilt: string[] = [];
    let splitsInRun = 0;
    sentences.forEach((s, idx) => {
      if ((inRun[idx] && lens[idx] >= 18 && splitsInRun < 2 && idx % 2 === 1) || lens[idx] >= 32) {
        const m = s.match(/^([^,]{25,120}),\s+(and|but|so)\s+(.+)$/i);
        if (m && (m[3].match(/\S+/g) ?? []).length >= 5) {
          const connector = m[2].toLowerCase();
          const first = m[1].trim().replace(/[;:]$/, "") + ".";
          const rest = connector === "but" ? "But " + m[3] : m[3][0].toUpperCase() + m[3].slice(1);
          rebuilt.push(first, rest);
          if (inRun[idx]) splitsInRun++;
          return;
        }
      }
      rebuilt.push(s);
    });
    return rebuilt.join(" ");
  }).join("\n\n");
}

function wcount(s: string): number {
  return (s.match(/\S+/g) ?? []).length;
}

function cvOf(lens: number[]): number {
  if (lens.length === 0) return 0;
  const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
  if (mean === 0) return 0;
  const v = lens.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / lens.length;
  return Math.sqrt(v) / mean;
}

// Raise sentence-length variance: split long compound sentences so one half is short and punchy
function enforceBurstiness(text: string, targetCv: number): string {
  const paras = text.split(/\n\s*\n+/).map(p => splitSentences(p));
  const total = paras.flat().length;
  if (total < 4) return text;

  let splits = 0;
  while (splits < 8) {
    const lens = paras.flat().map(wcount);
    if (cvOf(lens) >= targetCv) break;

    let pick: { pi: number; si: number; first: string; second: string; conn: string; shortLen: number; len: number } | null = null;
    paras.forEach((sents, pi) => sents.forEach((s, si) => {
      const len = wcount(s);
      if (len < 14) return;
      for (const m of s.matchAll(/,\s+(and|but|so|yet)\s+/gi)) {
        const idx = m.index ?? 0;
        const first = s.slice(0, idx).trim();
        const second = s.slice(idx + m[0].length).trim();
        const a = wcount(first), b = wcount(second);
        if (Math.min(a, b) < 3 || Math.max(a, b) < 9 || !second) continue;
        const shortLen = Math.min(a, b);
        if (!pick || shortLen < pick.shortLen || (shortLen === pick.shortLen && len > pick.len)) {
          pick = { pi, si, first, second, conn: m[1].toLowerCase(), shortLen, len };
        }
      }
    }));
    if (!pick) break;
    const p = pick as { pi: number; si: number; first: string; second: string; conn: string };
    const head = p.first.replace(/[;:,]$/, "") + ".";
    const cap = p.second[0].toUpperCase() + p.second.slice(1);
    const tail = p.conn === "but" ? "But " + p.second : p.conn === "yet" ? "Yet " + p.second : p.conn === "so" ? "So " + p.second : cap;
    paras[p.pi].splice(p.si, 1, head, tail);
    splits++;
  }
  // Still too even? Merge a couple of adjacent mid-length sentences with a semicolon to create long ones
  let merges = 0;
  while (merges < 2) {
    if (cvOf(paras.flat().map(wcount)) >= targetCv) break;
    let done = false;
    for (const sents of paras) {
      for (let i = 0; i + 1 < sents.length && !done; i++) {
        const a = wcount(sents[i]), b = wcount(sents[i + 1]);
        const nextWord = sents[i + 1].match(/^[A-Za-z']+/)?.[0] ?? "";
        if (a >= 8 && a <= 18 && b >= 8 && b <= 18 && a + b <= 32 && !sents[i].includes(";") && !sents[i + 1].includes(";") && LOWERABLE.has(nextWord.toLowerCase()) && nextWord !== "I" && !/^(?:this|these|those|that)$/i.test(nextWord)) {
          const first = sents[i].replace(/[.!?]$/, "");
          sents.splice(i, 2, first + "; " + sents[i + 1][0].toLowerCase() + sents[i + 1].slice(1));
          done = true;
        }
      }
      if (done) break;
    }
    if (!done) break;
    merges++;
  }
  return paras.map(sents => sents.join(" ")).join("\n\n");
}

function polishDeterministic(text: string, tone: Tone, light = false): string {
  // Mask direct quotes and URLs so rule-based edits never alter them
  const masked: string[] = [];
  let out = text.trim().replace(/["“][^"”]{3,200}["”]|https?:\/\/\S+/g, m => {
    masked.push(m);
    return "\uE000" + (masked.length - 1) + "\uE001";
  });
  out = rewriteOpeners(out, tone);
  out = applyPhraseSwaps(out);
  out = out.replace(/\s*—\s*/g, ", ");
  if (tone !== "Academic") {
    out = applyContractions(out);
    if (!light) out = reshapeRhythm(out);
  }
  if (!light) out = enforceBurstiness(out, tone === "Academic" ? 0.38 : 0.46);
  out = out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.;:!?])/g, "$1")
    .replace(/,\s*,/g, ",")
    .trim();
  return out.replace(/\uE000(\d+)\uE001/g, (_m, i: string) => masked[Number(i)] ?? "");
}

/* ------------------------------------------------------------------ */
/*  Fact guard & draft evaluation                                      */
/* ------------------------------------------------------------------ */

function extractFacts(text: string): string[] {
  const nums = (text.match(/\d[\d,.]*%?/g) ?? []).map(n => n.replace(/[.,]+$/, "")).filter(Boolean);
  const urls = text.match(/https?:\/\/\S+/g) ?? [];
  const quotes = text.match(/["“][^"”]{3,80}["”]/g) ?? [];
  return [...new Set([...nums, ...urls, ...quotes])];
}

function factsPreserved(input: string, output: string): boolean {
  const facts = extractFacts(input);
  if (facts.length === 0) return true;
  const kept = facts.filter(f => output.includes(f)).length;
  return kept / facts.length >= 0.9;
}

const COVERAGE_STOP = new Set([
  "about", "their", "there", "would", "should", "could", "which", "these", "those", "other", "being", "through",
  "between", "because", "while", "where", "after", "before", "still", "every", "among", "within", "without",
  "however", "therefore", "furthermore", "toward", "towards", "greatly", "actively", "properly", "effectively",
  "including", "important", "suitable", "positive", "practical", "different", "another", "something", "whatever",
]);

function stemWord(w: string): string {
  return w.toLowerCase().replace(/[^a-z]/g, "").replace(/(?:ational|ations|ation|ments|ment|ness|ities|ity|ings|ing|ally|ly|ies|ied|ed|es|s)$/, "");
}

// Share of the input's content terms (6+ letters) that still appear in the output, matched by stem
function keyTermCoverage(input: string, output: string): { ratio: number; missing: string[] } {
  const outStems = (output.match(/[A-Za-z]+/g) ?? []).map(stemWord).filter(Boolean);
  const outSet = new Set(outStems);
  const seen = new Set<string>();
  const terms: Array<{ stem: string; word: string }> = [];
  for (const w of input.match(/[A-Za-z]{6,}/g) ?? []) {
    const lw = w.toLowerCase();
    if (COVERAGE_STOP.has(lw)) continue;
    const st = stemWord(lw);
    if (st.length < 4 || seen.has(st)) continue;
    seen.add(st);
    terms.push({ stem: st, word: lw });
  }
  if (terms.length === 0) return { ratio: 1, missing: [] };
  const listWords = new Set(
    [...input.matchAll(/(?:,\s+|\band\s+|\bor\s+)([A-Za-z]{6,})\b|\b([A-Za-z]{6,}),/g)].map(m => (m[1] ?? m[2]).toLowerCase())
  );
  const covered = (st: string) => outSet.has(st) || (st.length >= 5 && outStems.some(o => o.length >= 5 && o.slice(0, 5) === st.slice(0, 5)));
  const missingTerms = terms.filter(t => !covered(t.stem));
  // Words that were list items in the original matter most; show them first
  const missing = [...missingTerms.filter(t => listWords.has(t.word)), ...missingTerms.filter(t => !listWords.has(t.word))].map(t => t.word);
  return { ratio: (terms.length - missing.length) / terms.length, missing };
}

interface JudgeResult {
  ai: number;
  summary: string;
  sentences?: Array<{ text: string; aiScore: number; note: string }>;
}

interface DraftEval {
  coverage: number;
  missing: string[];
  blended?: number;
  judge?: JudgeResult | null;
  text: string;
  stats: StylometricStats;
  flagged: SentenceAnalysis[];
  words: number;
  valid: boolean;
  rank: number;
}

function evaluateDraft(text: string, input: string, inputWords: number): DraftEval {
  const stats = computeStylometricProfile(text);
  const flagged = stats.sentenceAnalyses.filter(s => s.ai >= HUMANIZE_FLAG_THRESHOLD);
  const words = countWords(text);
  const cov = keyTermCoverage(input, text);
  const valid = words >= inputWords * 0.8 && words <= inputWords * 1.3 + 10 && factsPreserved(input, text) && cov.ratio >= MIN_COVERAGE;
  return {
    text, stats, flagged, words, valid,
    coverage: cov.ratio, missing: cov.missing,
    rank: stats.aiScore + flagged.length * 2 + Math.round((1 - cov.ratio) * 25),
  };
}

/* ------------------------------------------------------------------ */
/*  Prompts                                                            */
/* ------------------------------------------------------------------ */

const BANNED_WORDS_LINE =
  "transformative, rapidly emerging, ever-evolving, delve, tapestry, testament, crucial, vital, pivotal, paramount, realm, landscape, foster, leverage, holistic, underscore, utilize, facilitate, comprehensive, robust, seamless, myriad, plethora, multifaceted, harness, empower, elevate, unlock, furthermore, moreover, additionally, in conclusion, moral compass";

const PATTERN_EXAMPLES = [
  "Examples of recasting (rewrite the structure, not just the words):",
  "- \"It's not just a tool, it's a revolution.\" -> \"Most people use it as a tool. Some are rebuilding their whole workflow around it.\"",
  "- \"The ruling passed, highlighting the need for stronger oversight.\" -> \"The ruling passed. Oversight is the next fight.\"",
  "- \"Whether you're a beginner or an expert, this guide has something for you.\" -> \"Beginners will find the basics here. Experts can skip to part three.\"",
  "- \"By prioritizing sleep, individuals can improve their overall well-being.\" -> \"Sleep more and most things get easier.\"",
].join("\n");

function buildHumanizePrompt(tone: Tone, targetWords: number, inputProfile: StylometricStats): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.92));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));

  const toneGuide =
    tone === "Casual"
      ? "Write like a real person talking candidly to a friend: relaxed, direct, everyday verbs, natural contractions (it's, don't, they're, that's)."
      : tone === "Academic"
      ? "Write like a seasoned human scholar: clear, direct, concrete phrasing without stiff filler or repeated sentence templates. Keep a formal register, but avoid stock transitions."
      : "Write like a sharp human writer: plainspoken, natural and direct, with contractions and concrete everyday words. MATCH THE ORIGINAL'S FORMALITY: if the input reads like an essay or report, stay clean and standard, and avoid slang (folks, kids, ditch, knack, guys, stuff).";

  const presentIds = Object.keys(inputProfile.patternCounts).filter(id => PATTERN_BY_ID.has(id));
  const patternGuide = presentIds.length > 0
    ? ["This text contains these specific AI sentence patterns. Eliminate every one:"]
        .concat(presentIds.map(id => "- " + PATTERN_BY_ID.get(id)!.label + ": " + PATTERN_BY_ID.get(id)!.fix))
    : [];

  return [
    "Rewrite the user's text so it reads as 100% human-written. " + toneGuide,
    "Rules:",
    "0. FIDELITY (highest priority): Cover EVERY distinct idea and EVERY item in every list from the input (if it names five skills, keep all five). Do not add claims, examples, advice or opinions that the input does not make. Keep the author's point of view (don't introduce 'we' or 'I' if the input doesn't use them). Accuracy beats rhythm.",
    "1. LENGTH: Input is " + targetWords + " words. Output MUST be " + minWords + "-" + maxWords + " words. Keep all facts, numbers, names, quotes and paragraph breaks. Never invent new facts. Do not summarize.",
    "2. RHYTHM: Mix very short sentences (3-8 words) with longer ones (18-28 words). Never write three similarly sized sentences in a row. An occasional fragment or a sentence starting with And, But or So is fine.",
    "3. STRUCTURE: Recast sentences from scratch. Change the subject, reorder clauses, vary openers. Do not just swap synonyms in the original skeleton.",
    "4. PATTERNS TO AVOID EVERYWHERE: 'not just X but Y' contrasts; trailing '-ing' commentary clauses (', highlighting...', ', ensuring...'); 'Whether you're A or B'; 'By doing X, ...' openers; neat lists of three; em dashes; scene-setting openers like 'In today's world'; 'It is important to note'; summary or moral-of-the-story closing lines; stock transitions at sentence starts (However, Moreover, Therefore, Overall).",
    "4b. VOICE: Sound like one specific person, not a polished committee. Use plain, slightly uneven phrasing. Vary paragraph size. Do NOT give every paragraph the same shape (claim, explanation, tidy wrap-up); never close a paragraph with a neat summary line. Use the text's own details instead of generic abstractions. At most two deliberate fragments in the whole text; every other sentence must be complete and grammatical. Don't repeat the same verb in neighbouring sentences. A short remark or question is fine only if the register allows it, and never add facts that aren't in the input.",
    "4c. TARGET SHAPE: Sentence lengths should range from 3 to 35 words, with several under 8. If two neighbouring sentences are within 5 words of each other in length, change one.",
    "5. WORDS: Prefer plain concrete words over abstract nouns. Never use: " + BANNED_WORDS_LINE + ". Also avoid stock idioms and stacked metaphors (move the needle, sweat equity, dividends, heavy lifting, ahead of the curve, game plan, betting on); say the plain thing.",
    patternGuide.join("\n"),
    PATTERN_EXAMPLES,
    "6. Output ONLY the rewritten text. No intro, no quotes, no commentary.",
  ].filter(Boolean).join("\n");
}

const RESTRUCTURE_ANGLES = [
  "Open with the most concrete detail from the text instead of the general claim, and reorder ideas where the logic allows.",
  "Treat each paragraph like a quick spoken explanation: lead with a short remark, then the detail, and let one idea run long and messy where natural.",
  "Combine or reorder sentences so the order differs clearly from the original. Open sentences with different kinds of words (a name, a number, a verb, a short remark).",
];

function buildRestructurePrompt(tone: Tone, targetWords: number, inputProfile: StylometricStats, attempt: number): string {
  return buildHumanizePrompt(tone, targetWords, inputProfile) +
    "\nSECOND ATTEMPT: an earlier rewrite still scored as AI-written. Take a clearly different approach this time. " +
    RESTRUCTURE_ANGLES[attempt % RESTRUCTURE_ANGLES.length];
}

function buildProofreadPrompt(targetWords: number, missing: string[]): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.9));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));
  return [
    "You are a careful copy editor. You receive an ORIGINAL text and a REWRITTEN DRAFT of it. Edit the draft so it is accurate and polished while keeping its voice.",
    "1. Fix every grammar error, broken or missing-word sentence, wrong agreement, and unclear pronoun.",
    "2. Restore any idea, list item or fact from the ORIGINAL that the draft dropped" + (missing.length > 0 ? " (check especially: " + missing.slice(0, 10).join(", ") + ")" : "") + ". Use plain wording.",
    "3. Delete or replace anything the draft added that the ORIGINAL does not say (new claims, advice, examples, opinions, a changed point of view).",
    "4. Replace stock idioms and stacked metaphors (move the needle, sweat equity, dividends, heavy lifting, ahead of the curve, etc.) with plain literal wording. Remove slang that doesn't match the ORIGINAL's formality.",
    "5. KEEP the draft's sentence rhythm: do not merge or lengthen its short sentences. Do not add formal transitions (Furthermore, Moreover, However, Therefore), em dashes, 'not only...but also', or neat lists of three. At most two deliberate fragments in the whole text.",
    "6. Keep paragraph breaks and keep the length within " + minWords + "-" + maxWords + " words.",
    "Return ONLY the edited text, with no commentary.",
  ].join("\n");
}

function buildTargetedPrompt(tone: Tone, targetWords: number, ev: DraftEval, judge?: JudgeResult | null): string {
  const minWords = Math.max(8, Math.round(targetWords * 0.92));
  const maxWords = Math.max(15, Math.round(targetWords * 1.15));
  const flagged = [...ev.flagged].sort((a, b) => b.ai - a.ai).slice(0, 10);

  const lines = flagged.map((s, i) =>
    (i + 1) + ". \"" + s.text + "\"\n   Detected: " + s.notes.join("; ") + "\n   Fix: " + s.fixes.join(" ")
  );

  const localNorms = new Set(flagged.map(f => normalizeForMatch(f.text)));
  const judgeLines = (judge?.sentences ?? [])
    .filter(js => js.aiScore >= 60 && !localNorms.has(normalizeForMatch(js.text)))
    .slice(0, 5)
    .map((js, i) => (flagged.length + i + 1) + ". \"" + js.text + "\"\n   Reviewer note: " + js.note + "\n   Fix: Rewrite so it sounds like a specific person wrote it, with a different shape and length from its neighbours.");
  const reviewerLine = judge?.summary ? "A separate AI-detector review said: " + judge.summary : "";

  const globalFixes: string[] = [];
  if (ev.stats.cv < 0.42) globalFixes.push("Overall rhythm is still too even (CV " + ev.stats.cv + "): make some sentences very short and others long.");
  if (tone !== "Academic" && ev.stats.contractionRate < 1.2) globalFixes.push("Add natural contractions where it sounds spoken.");
  if (ev.coverage < GOOD_COVERAGE && ev.missing.length > 0) globalFixes.push("The draft DROPPED ideas from the original. Work these back in using plain wording (synonyms are fine): " + ev.missing.slice(0, 10).join(", ") + ". Do not add anything the original doesn't say.");
  if (ev.stats.abstractRate >= 7) globalFixes.push("Too many abstract nouns ending in -tion/-ment/-ity (" + ev.stats.abstractRate + "% of words). Use verbs and concrete nouns instead.");
  if (ev.stats.avgWordLen >= 5.2) globalFixes.push("Words are too long on average (" + ev.stats.avgWordLen + " letters). Use shorter, simpler words.");
  if (ev.stats.passiveRate >= 0.3) globalFixes.push("Too much passive voice. Name who does what.");
  if (ev.words < targetWords * 0.9) globalFixes.push("The draft is too short; restore detail from the original without adding new facts.");

  return [
    "You are editing a draft that an AI-text detector still flags. Tone: " + tone + ".",
    "Rewrite ONLY the flagged sentences below, from scratch. Change the sentence structure, not just individual words. Leave every other sentence exactly as written.",
    "Flagged sentences:",
    lines.concat(judgeLines).length > 0 ? lines.concat(judgeLines).join("\n") : "(none flagged individually; apply the global fixes)",
    reviewerLine,
    globalFixes.length > 0 ? "Global fixes: " + globalFixes.join(" ") : "",
    PATTERN_EXAMPLES,
    "Keep every fact, number, name and paragraph break. Total length must stay " + minWords + "-" + maxWords + " words. Never use: " + BANNED_WORDS_LINE + ".",
    "Return the COMPLETE revised text only, with no commentary.",
  ].filter(Boolean).join("\n");
}

/* ------------------------------------------------------------------ */
/*  Model calls (unchanged behaviour)                                  */
/* ------------------------------------------------------------------ */

async function callGroq(
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number,
  maxTokens = 2600
): Promise<{ text?: string; error?: string; rateLimited?: boolean }> {
  const models = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"];
  let lastError = "";

  for (const model of models) {
    try {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
        temperature,
        max_tokens: maxTokens,
      };
      if (seed !== undefined) {
        payload.seed = seed;
      } else {
        payload.frequency_penalty = 0.35;
        payload.presence_penalty = 0.25;
      }

      const res = await postJson(
        GROQ_HOST,
        "/openai/v1/chat/completions",
        { Authorization: "Bearer " + apiKey },
        payload,
        28000
      );
      if (res.status === 413 || res.status === 429) {
        lastError = "Groq " + model + " (" + res.status + ")";
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        lastError = "Groq " + model + " (" + res.status + "): " + res.body.slice(0, 120);
        continue;
      }
      const parsed = groqResponse.parse(JSON.parse(res.body));
      const text = parsed.choices?.at(0)?.message?.content?.trim();
      if (text) return { text };
      lastError = "Groq " + model + " returned empty text.";
    } catch (err) {
      lastError = "Groq " + model + " error: " + (err instanceof Error ? err.message : "failed");
    }
  }

  return { error: lastError, rateLimited: lastError.includes("429") || lastError.includes("413") };
}

async function callGemini(
  model: string,
  apiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number,
  maxTokens = 3200
): Promise<{ text?: string; error?: string }> {
  try {
    const path = "/v1beta/models/" + model + ":generateContent?key=" + encodeURIComponent(apiKey);
    const generationConfig: Record<string, unknown> = {
      maxOutputTokens: maxTokens,
      temperature,
      topP: 0.95,
    };
    if (seed !== undefined) {
      generationConfig.seed = seed;
    }
    const res = await postJson(
      GEMINI_HOST,
      path,
      {},
      {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig,
      },
      28000
    );
    if (res.status < 200 || res.status >= 300) {
      return { error: "Gemini " + model + " (" + res.status + "): " + res.body.slice(0, 120) };
    }
    const payload = geminiResponse.parse(JSON.parse(res.body));
    const firstCandidate = payload.candidates?.at(0);
    const text = firstCandidate?.content?.parts.map(part => part.text ?? "").join("").trim();
    return text ? { text } : { error: "Gemini " + model + " returned empty text." };
  } catch (err) {
    return { error: "Gemini " + model + " error: " + (err instanceof Error ? err.message : "failed") };
  }
}

async function generateText(
  groqKey: string,
  geminiKey: string,
  systemPrompt: string,
  userText: string,
  temperature = 0.98,
  seed?: number,
  maxTokens = 2600,
  geminiFirst = false
): Promise<{ text?: string; errors: string[] }> {
  const errors: string[] = [];

  const tryGroq = async (): Promise<string | undefined> => {
    if (!groqKey) return undefined;
    const gr = await callGroq(groqKey, systemPrompt, userText, temperature, seed, maxTokens);
    if (gr.error) errors.push(gr.error);
    return gr.text;
  };
  const tryGemini = async (): Promise<string | undefined> => {
    if (!geminiKey) return undefined;
    for (const model of ["gemini-3-flash-preview", "gemini-3.1-flash-lite-preview"]) {
      const g = await callGemini(model, geminiKey, systemPrompt, userText, temperature, seed, maxTokens);
      if (g.text) return g.text;
      if (g.error) errors.push(g.error);
    }
    return undefined;
  };

  const order = geminiFirst ? [tryGemini, tryGroq] : [tryGroq, tryGemini];
  for (const attempt of order) {
    const text = await attempt();
    if (text) return { text, errors };
  }
  return { errors };
}

/* ------------------------------------------------------------------ */
/*  Humanizer endpoint                                                 */
/* ------------------------------------------------------------------ */

export async function handleHumanize(request: Request, key: string | undefined): Promise<Response> {
  try {
    return await humanize(request, key);
  } catch (err) {
    return json({ error: "Server exception: " + (err instanceof Error ? err.message : "Unknown error") }, 500);
  }
}

const MAX_TARGETED_PASSES = 3;
const TIME_BUDGET_MS = 48000;
const LOOP_RESERVE_MS = 20000; // time kept back for the final proofread
const PROOFREAD_MAX_SCORE = 35;
const PROOFREAD_TOLERANCE = 8;
const TARGET_SCORE = 28;

// Lower is better: detector score, plus a penalty for flagged sentences and for dropped content
function effScore(ev: DraftEval): number {
  return (ev.blended ?? ev.stats.aiScore) + ev.flagged.length + Math.round((1 - ev.coverage) * 25);
}

function pickBest(drafts: DraftEval[]): DraftEval {
  return drafts.reduce((a, b) => {
    if (a.valid !== b.valid) return a.valid ? a : b;
    return effScore(a) <= effScore(b) ? a : b;
  });
}

async function humanize(request: Request, key: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = rewriteSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters and a Natural, Casual, or Academic tone." }, 400);

  const geminiKey = (key || process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();
  if (!geminiKey && !groqKey) {
    return json({ error: "No API key found in Vercel environment variables (GROQ_API_KEY or GEMINI_API_KEY)." }, 503);
  }

  const startedAt = Date.now();
  const timeLeft = () => TIME_BUDGET_MS - (Date.now() - startedAt);
  const { text: input, tone } = parsed.data;
  const inputWords = countWords(input);
  const maxTokens = Math.min(2800, Math.max(700, Math.round(inputWords * 2.4)));
  const inputProfile = computeStylometricProfile(input);

  // Score a draft with the SAME blend the detector reports (local engine + seeded LLM judge)
  const scoreDraft = async (ev: DraftEval): Promise<void> => {
    ev.judge = null;
    ev.blended = ev.stats.aiScore;
    if (timeLeft() < 6000) return;
    const judge = await detectWithLLM(groqKey, geminiKey, ev.text, ev.stats, detectSeed(ev.text));
    if (judge) {
      ev.judge = judge;
      ev.blended = blendScore(ev.stats, judge.ai);
    }
  };

  // Pass 1: two independent full rewrites in parallel, keep the better one
  const prompt1 = buildHumanizePrompt(tone, inputWords, inputProfile);
  const firstRound = await Promise.all([
    generateText(groqKey, geminiKey, prompt1, input, 0.95, undefined, maxTokens),
    generateText(groqKey, geminiKey, prompt1, input, 1.05, undefined, maxTokens),
  ]);
  const drafts = firstRound
    .filter(r => r.text)
    .map(r => evaluateDraft(polishDeterministic(r.text as string, tone), input, inputWords));
  if (drafts.length === 0) {
    const errs = firstRound.flatMap(r => r.errors);
    return json({ error: [...new Set(errs)].join(" | ") || "Humanization failed." }, 502);
  }
  await Promise.all(drafts.map(scoreDraft));
  let best = pickBest(drafts);
  let passes = 1;

  const trace: Array<{ stage: string; local: number; detector: number | null; flagged: number; valid: boolean }> = [];
  const record = (stage: string, ev: DraftEval) =>
    trace.push({ stage, local: ev.stats.aiScore, detector: ev.blended ?? null, flagged: ev.flagged.length, valid: ev.valid });
  drafts.forEach((d, i) => record("rewrite-" + (i + 1), d));

  // Pass 2+: rewrite what the pattern engine AND the detector judge still flag; if a pass doesn't help, change strategy
  let stuck = 0;
  let stopReason = "max-passes";
  for (let n = 0; n < MAX_TARGETED_PASSES; n++) {
    const score = best.blended ?? best.stats.aiScore;
    if (score <= TARGET_SCORE && best.flagged.length === 0 && best.valid && best.coverage >= GOOD_COVERAGE) { stopReason = "target-reached"; break; }
    if (timeLeft() < LOOP_RESERVE_MS) { stopReason = "time-budget"; break; }

    const restructure = stuck >= 1;
    const res = restructure
      ? await generateText(groqKey, geminiKey, buildRestructurePrompt(tone, inputWords, inputProfile, n), input, 1.1, undefined, maxTokens, n % 2 === 0)
      : await generateText(groqKey, geminiKey, buildTargetedPrompt(tone, inputWords, best, best.judge), best.text, 0.9, undefined, maxTokens, n % 2 === 1);
    passes++;
    if (!res.text) { stopReason = "model-unavailable"; break; }

    const candidate = evaluateDraft(polishDeterministic(res.text, tone), input, inputWords);
    await scoreDraft(candidate);
    record(restructure ? "restructure" : "targeted", candidate);

    const improved =
      (candidate.valid && !best.valid) ||
      (candidate.valid === best.valid && effScore(candidate) < effScore(best));
    if (improved) { best = candidate; stuck = 0; } else { stuck++; }
  }

  // Final quality pass: low-temperature copy edit against the original (grammar, dropped ideas, added claims, idioms)
  let proofread = "skipped-time";
  const salvageable = best.valid || (best.words >= inputWords * 0.8 && best.words <= inputWords * 1.3 + 10 && factsPreserved(input, best.text));
  if (salvageable && timeLeft() > 9000) {
    const pcRes = await generateText(
      groqKey, geminiKey, buildProofreadPrompt(inputWords, best.missing),
      "ORIGINAL:\n" + input + "\n\nREWRITTEN DRAFT:\n" + best.text, 0.3, undefined, maxTokens
    );
    if (!pcRes.text) {
      proofread = "skipped-model";
    } else {
      const pc = evaluateDraft(polishDeterministic(pcRes.text, tone, true), input, inputWords);
      await scoreDraft(pc);
      record("proofread", pc);
      const pcScore = pc.blended ?? pc.rank;
      const bScore = best.blended ?? best.rank;
      const coverageGain = pc.coverage - best.coverage;
      const scoreOk = pcScore <= Math.max(PROOFREAD_MAX_SCORE, bScore + PROOFREAD_TOLERANCE);
      const worthIt = coverageGain >= 0.1 && pcScore <= 45;
      const accept = best.valid
        ? pc.valid && pc.coverage >= best.coverage - 0.02 && (scoreOk || worthIt)
        : pc.valid && pcScore <= 50; // best draft failed validity (e.g. dropped ideas): the proofread is the repair
      if (accept) {
        best = pc;
        proofread = "applied";
      } else {
        proofread = pc.valid ? "rejected-score" : "rejected-invalid";
      }
    }
  }

  // Safety net: if no draft kept the facts and length, fall back to the rule-based cleanup of the original
  let finalEval = best;
  if (!best.valid) {
    const safe = evaluateDraft(polishDeterministic(input, tone), input, inputWords);
    if (safe.valid) finalEval = safe;
  }

  return json({
    text: finalEval.text,
    aiBefore: inputProfile.aiScore,
    aiAfterLocal: finalEval.stats.aiScore,
    aiAfterDetector: finalEval.blended ?? null,
    passes,
    remainingFlags: finalEval.flagged.length,
    stopReason,
    proofread,
    coverage: Number(finalEval.coverage.toFixed(2)),
    missingTerms: finalEval.missing.slice(0, 10),
    trace,
    patternsFound: patternSummary(inputProfile.patternCounts),
  });
}

/* ------------------------------------------------------------------ */
/*  Detector endpoint                                                  */
/* ------------------------------------------------------------------ */

export async function handleDetect(request: Request, token: string | undefined): Promise<Response> {
  try {
    return await detect(request, token);
  } catch {
    return json({ error: "Detection couldn't complete. Please try again." }, 500);
  }
}

async function detectWithLLM(
  groqKey: string,
  geminiKey: string,
  text: string,
  stats: StylometricStats,
  seed: number
): Promise<{ ai: number; summary: string; sentences?: Array<{ text: string; aiScore: number; note: string }> } | null> {
  const found = patternSummary(stats.patternCounts).slice(0, 6).map(p => p.label + " x" + p.count).join("; ") || "none";
  const judgePrompt = [
    "You are a forensic AI writing detector. Score the text from 0 (human) to 100 (raw AI).",
    "Telemetry: burstiness CV=" + stats.cv + " (<0.30 is uniform AI; >0.42 is varied human), AI vocabulary=" + stats.clicheCount + ", contractions=" + stats.contractionRate + "%, flagged sentences=" + Math.round(stats.flaggedRatio * 100) + "%.",
    "Pattern engine found: " + found + ".",
    "Look for: 'not just X but Y' contrasts, trailing -ing commentary clauses, scene-setting openers, stock transitions, neat triples, symmetrical paragraph shapes, abstract nouns, tidy summary closers, no concrete specifics, no personality.",
    "Rules:",
    "- Uniform rhythm, formal uncontracted phrasing, or several of the patterns above -> score 80 to 98.",
    "- High burstiness (CV>=0.40), natural contractions, concrete everyday words, no patterns -> score 6 to 22.",
    "Also list up to 5 sentences that read as AI-written even if the pattern engine missed them, quoting each EXACTLY from the text.",
    "Return ONLY JSON: {\"aiScore\": number, \"summary\": \"1 short sentence\", \"sentences\": [{\"text\": \"...\", \"aiScore\": number, \"note\": \"...\"}]}",
  ].join("\n");

  const res = await generateText(groqKey, geminiKey, judgePrompt, text.slice(0, 3200), 0, seed, 800);
  if (!res.text) return null;

  try {
    const start = res.text.indexOf("{");
    const end = res.text.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const parsed = aiJudgeSchema.parse(JSON.parse(res.text.slice(start, end + 1)));
    return {
      ai: Math.round(parsed.aiScore),
      summary: parsed.summary,
      sentences: parsed.sentences,
    };
  } catch {
    return null;
  }
}

function buildSentencePayload(
  stats: StylometricStats,
  judgeSentences?: Array<{ text: string; aiScore: number; note: string }>
): DetectionPayload["sentences"] {
  const rows = stats.sentenceAnalyses.map(s => ({
    text: s.text,
    ai: s.ai,
    note: s.notes.length > 0 ? s.notes.join("; ") : "Reads naturally",
    patterns: s.patterns,
    fix: s.fixes.join(" "),
    _norm: normalizeForMatch(s.text),
  }));

  // Merge in sentences the LLM judge flagged that the pattern engine under-scored
  for (const js of judgeSentences ?? []) {
    const n = normalizeForMatch(js.text);
    if (n.length < 10) continue;
    const row = rows.find(r => r._norm === n || r._norm.includes(n) || n.includes(r._norm));
    if (!row) continue;
    const llm = Math.round(js.aiScore);
    if (llm > row.ai) {
      row.ai = Math.round(row.ai * 0.5 + llm * 0.5);
      if (js.note && llm >= 60) {
        row.note = row.note === "Reads naturally" ? "Detector: " + js.note : row.note + "; Detector: " + js.note;
      }
    }
  }

  return rows.map(({ _norm, ...rest }) => rest);
}

// Same blend the /detect endpoint reports, so the humanizer optimises the number users actually see
function blendScore(stats: StylometricStats, judgeAi: number): number {
  let finalAi = Math.round(stats.aiScore * 0.6 + judgeAi * 0.4);
  const enoughText = stats.wordCount >= 60 && stats.sentenceCount >= 4;
  if (stats.patternLoad === 0 && stats.clicheCount === 0 && stats.cv >= 0.40 && stats.contractionRate >= 0.8) {
    finalAi = Math.min(finalAi, 23);
  } else if (enoughText && (stats.clicheCount >= 3 || stats.flaggedRatio >= 0.5 || stats.cv < 0.24)) {
    finalAi = Math.max(finalAi, 80);
  }
  return Math.max(4, Math.min(98, finalAi));
}

function detectSeed(text: string): number {
  return deterministicHash("v14:" + text.trim().replace(/\s+/g, " "));
}

function verdictFor(ai: number): string {
  return ai >= 65 ? "Likely AI-written" : ai >= 35 ? "Mixed / Edited" : "Likely Human-written";
}

async function detect(request: Request, _token: string | undefined): Promise<Response> {
  const body = await readBody(request);
  if (body instanceof Response) return body;
  const parsed = detectionSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Provide 1–5,000 characters to analyze." }, 400);

  const normalizedKey = "v14:" + parsed.data.text.trim().replace(/\s+/g, " ");
  const cached = detectCache.get(normalizedKey);
  if (cached) {
    return json(cached);
  }

  const local = analyzeText(parsed.data.text);
  const stats = computeStylometricProfile(parsed.data.text);
  const seed = detectSeed(parsed.data.text);
  const summaryList = patternSummary(stats.patternCounts);

  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  const groqKey = (process.env.GROQ_API_KEY || "").trim();

  const remember = (payload: DetectionPayload) => {
    if (detectCache.size > 200) {
      const firstKey = detectCache.keys().next().value;
      if (firstKey) detectCache.delete(firstKey);
    }
    detectCache.set(normalizedKey, payload);
  };

  if (groqKey || geminiKey) {
    const judge = await detectWithLLM(groqKey, geminiKey, parsed.data.text, stats, seed);
    if (judge) {
      // Blend pattern + stylometric engine (60%) with seeded LLM forensic judgment (40%)
      const finalAi = blendScore(stats, judge.ai);

      const resultPayload: DetectionPayload = {
        ...local,
        ai: finalAi,
        human: 100 - finalAi,
        verdict: verdictFor(finalAi),
        sentences: buildSentencePayload(stats, judge.sentences),
        patternSummary: summaryList,
        flaggedSentences: stats.sentenceAnalyses.filter(s => s.ai >= FLAG_THRESHOLD).length,
        source: "Tandext Neural Detector · " + judge.summary,
      };
      remember(resultPayload);
      return json(resultPayload);
    }
  }

  const fallbackPayload: DetectionPayload = {
    ...local,
    ai: stats.aiScore,
    human: 100 - stats.aiScore,
    verdict: verdictFor(stats.aiScore),
    sentences: buildSentencePayload(stats),
    patternSummary: summaryList,
    flaggedSentences: stats.sentenceAnalyses.filter(s => s.ai >= FLAG_THRESHOLD).length,
    source: "Tandext Pattern Engine · CV " + stats.cv + " · " + summaryList.length + " pattern types",
  };
  remember(fallbackPayload);
  return json(fallbackPayload);
}

// Exposed for tests only
export const __internals = { computeStylometricProfile, polishDeterministic, analyzeSentences, evaluateDraft, buildHumanizePrompt, buildTargetedPrompt, buildRestructurePrompt, buildProofreadPrompt, enforceBurstiness, keyTermCoverage, humanizeHandler: handleHumanize };
