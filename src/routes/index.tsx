import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  CircleHelp,
  ClipboardPaste,
  Copy,
  FileCheck2,
  FileText,
  Home,
  Info,
  LoaderCircle,
  LockKeyhole,
  Menu,
  Paperclip,
  ScanSearch,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  UserRound,
  WandSparkles,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Transformation, WingLogo } from "@/components/transformation";
import {
  detectText,
  humanizeText,
  limitText,
  MAX_CHARACTERS,
  type Detection,
  type Tone,
} from "@/lib/text-tools";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "tandext — Detect AI. Humanize Text." },
      {
        name: "description",
        content:
          "Check writing for AI patterns and make your text sound naturally human with tandext's private text workspace.",
      },
      { property: "og:title", content: "tandext — Detect AI. Humanize Text." },
      {
        property: "og:description",
        content:
          "Your private workspace for AI writing detection and natural text humanization.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

function Aurora({ bottom = false }: { bottom?: boolean }) {
  return (
    <div className={`aurora ${bottom ? "aurora-bottom" : ""}`} aria-hidden="true">
      <svg viewBox="0 0 1440 500" preserveAspectRatio="none">
        <defs>
          <linearGradient
            id={bottom ? "wave-bottom" : "wave-top"}
            x1="0"
            y1="0"
            x2="1"
            y2="1"
          >
            <stop stopColor="var(--primary)" />
            <stop offset=".3" stopColor="var(--accent)" />
            <stop offset=".65" stopColor="var(--background)" />
            <stop offset="1" stopColor="var(--primary)" />
          </linearGradient>
          <filter id={bottom ? "soft-bottom" : "soft-top"}>
            <feGaussianBlur stdDeviation="12" />
          </filter>
        </defs>
        <path
          d="M-50-20H480C350 100 172 75 42 227L-50 290ZM1470-20H1390C1300 120 1150 75 1130 209 1270 149 1370 130 1470 65ZM-40 315C174 279 105 491 352 435S850 269 1140 416C1303 270 1368 288 1480 245V345C1260 344 1290 460 1100 462S766 331 540 444 123 519-40 399Z"
          fill={`url(#${bottom ? "wave-bottom" : "wave-top"})`}
        />
        <path
          d="M-20 326C160 297 133 481 358 444S850 293 1120 428C1240 352 1349 283 1460 273M12-20C-20 90 43 138 45 211M1432-10C1330 127 1200 87 1132 197"
          fill="none"
          stroke="var(--primary)"
          strokeWidth="7"
          filter={`url(#${bottom ? "soft-bottom" : "soft-top"})`}
        />
      </svg>
    </div>
  );
}

const features = [
  {
    icon: ShieldCheck,
    title: "Accurate Detection",
    text: "Find AI-generated text with high precision.",
    detail:
      "Combines multi-model neural analysis with burstiness and sentence-rhythm checks to flag synthetic patterns quickly.",
  },
  {
    icon: WandSparkles,
    title: "Natural Humanization",
    text: "Make your text sound more human and authentic.",
    detail:
      "Rewrites stiff phrasing in Natural, Casual, or Academic tones while preserving your exact facts and intent.",
  },
  {
    icon: Zap,
    title: "Fast & Easy",
    text: "Get results in seconds.",
    detail:
      "Paste up to 5,000 characters or upload a .txt, .md, .docx, or .pdf file and transform your draft in one click.",
  },
  {
    icon: LockKeyhole,
    title: "100% Private",
    text: "Your text is never stored.",
    detail:
      "Every scan and rewrite runs statelessly with no-store headers—your drafts are never saved or used for training.",
  },
];

const faqs = [
  {
    q: "Is my text saved or used to train AI models?",
    a: "No. All detection and humanization requests run with no-store cache headers and are never written to any database.",
  },
  {
    q: "What file formats can I upload?",
    a: "You can upload plain text (.txt), Markdown (.md), Word (.docx), and PDF (.pdf) files up to 5 MB (trimmed automatically to the 5,000-character workspace limit).",
  },
  {
    q: "Which Humanizer tone should I choose?",
    a: "Use Natural for everyday articles and emails, Casual for conversational posts, and Academic for essays or research summaries.",
  },
  {
    q: "Are AI detection percentages 100% definitive?",
    a: "No AI detector is infallible. Always treat scores as helpful guidance alongside your own editorial judgment.",
  },
];

function unlockScroll() {
  if (typeof document === "undefined") return;
  document.documentElement.style.overflowY = "auto";
  document.body.style.overflowY = "auto";
  document.body.style.pointerEvents = "auto";
}

const dynamicImport = new Function(
  "url",
  "return import(/* @vite-ignore */ url)"
) as (url: string) => Promise<any>;

async function extractDocxText(file: File): Promise<string> {
  const mammothModule = await dynamicImport("https://esm.sh/mammoth@1.8.0");
  const mammoth = mammothModule.default ?? mammothModule;
  const buffer = await file.arrayBuffer();
  const { value } = await mammoth.extractRawText({ arrayBuffer: buffer });
  return value || "";
}

async function extractPdfText(file: File): Promise<string> {
  const pdfjsLib = await dynamicImport("https://esm.sh/pdfjs-dist@4.10.38");
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://esm.sh/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    isEvalSupported: false,
  });
  const pdf = await loadingTask.promise;
  const pages: string[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items
      .map((item: any) => ("str" in item ? item.str : ""))
      .join(" ");
    pages.push(pageText);
  }

  return pages.join("\n\n");
}

function Index() {
  const [tool, setTool] = useState<"detect" | "humanize">("detect");
  const [text, setText] = useState("");
  const [tone, setTone] = useState<Tone>("Natural");
  const [result, setResult] = useState<Detection | null>(null);
  const [rewrite, setRewrite] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState(false);
  const [highlightInput, setHighlightInput] = useState(false);
  const [dialog, setDialog] = useState<
    "signin" | "learn" | "about" | "faq" | null
  >(null);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState("");

  const fileInput = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!dialog) {
      const id = window.setTimeout(unlockScroll, 60);
      return () => window.clearTimeout(id);
    }
  }, [dialog]);

  function openWorkspace() {
    setDialog(null);
    setMenu(false);
    unlockScroll();
    setHighlightInput(true);
    window.setTimeout(() => {
      unlockScroll();
      const el = document.getElementById("workspace");
      if (el) {
        const y = el.getBoundingClientRect().top + window.scrollY - 96;
        window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
      }
      textareaRef.current?.focus({ preventScroll: true });
    }, 80);
    window.setTimeout(() => setHighlightInput(false), 1200);
  }

  function scrollToSection(id: string) {
    setDialog(null);
    setMenu(false);
    unlockScroll();
    if (id === "home") {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const el = document.getElementById(id);
    if (el) {
      const y = el.getBoundingClientRect().top + window.scrollY - 96;
      window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
    }
  }

  function changeTool(next: "detect" | "humanize") {
    setTool(next);
    setError("");
  }

  async function runTool() {
    if (!text.trim()) {
      setError("Paste some text or upload a file to get started.");
      return;
    }
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      if (tool === "detect") {
        setResult(await detectText(text));
      } else {
        setRewrite(await humanizeText(text, tone));
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Something went wrong. Please try again."
      );
    } finally {
      setBusy(false);
    }
  }

  async function pasteFromClipboard() {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        setError("Your clipboard is empty.");
        return;
      }
      setText(limitText(clip));
      setError(
        clip.length > MAX_CHARACTERS
          ? "Pasted text was trimmed to the 5,000 character limit."
          : ""
      );
      setResult(null);
      setRewrite("");
      textareaRef.current?.focus();
    } catch {
      setError("Clipboard access was blocked. Press Ctrl+V inside the box to paste.");
      textareaRef.current?.focus();
    }
  }

  function clearWorkspace() {
    setText("");
    setResult(null);
    setRewrite("");
    setError("");
    setCopied(false);
    textareaRef.current?.focus();
  }

  async function uploadFile(file: File | undefined) {
    if (!file) return;
    if (!/\.(txt|md|docx|pdf)$/i.test(file.name)) {
      setError("Please choose a .txt, .md, .docx, or .pdf file.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("Please choose a file smaller than 5 MB.");
      return;
    }
    setUploading(true);
    setError("");
    try {
      let content = "";
      if (/\.docx$/i.test(file.name)) {
        content = await extractDocxText(file);
      } else if (/\.pdf$/i.test(file.name)) {
        content = await extractPdfText(file);
      } else {
        content = await file.text();
      }

      if (!content.trim()) {
        setError(
          "No readable text was found in this file (scanned image PDFs are not supported)."
        );
        return;
      }

      setText(limitText(content));
      setError(
        content.length > MAX_CHARACTERS
          ? "Your file was trimmed to the 5,000 character limit."
          : ""
      );
      setResult(null);
      setRewrite("");
    } catch (err) {
      const reason = err instanceof Error ? err.message : "unknown error";
      setError(`This file couldn't be read (${reason}). Please try another file.`);
    } finally {
      setUploading(false);
    }
  }

  async function copyRewrite() {
    if (!rewrite) return;
    try {
      await navigator.clipboard.writeText(rewrite);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy to clipboard.");
    }
  }

  function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!authEmail.trim() || !authPassword.trim()) {
      setAuthNotice("Please enter your email and password.");
      return;
    }
    setUserEmail(authEmail.trim());
    setAuthNotice("");
    setAuthPassword("");
    setDialog(null);
  }

  const navItems = [
    { label: "Home", icon: Home, action: () => scrollToSection("home") },
    {
      label: "Features",
      icon: Star,
      action: () => scrollToSection("features"),
    },
    {
      label: "About",
      icon: Info,
      action: () => {
        setDialog("about");
        setMenu(false);
      },
    },
    {
      label: "FAQ",
      icon: CircleHelp,
      action: () => {
        setDialog("faq");
        setMenu(false);
      },
    },
  ];

  return (
    <main className="site" id="home" style={{ overflow: "visible" }}>
      <Aurora />
      <Aurora bottom />
      <div className="page-container">
        <nav
          className="navbar"
          aria-label="Main navigation"
          style={{ position: "sticky", top: "16px", zIndex: 40 }}
        >
          <a
            href="#home"
            className="logo-wrap"
            aria-label="tandext home"
            onClick={(e) => {
              e.preventDefault();
              scrollToSection("home");
            }}
          >
            <WingLogo />
            <span className="logo-divider" />
          </a>

          <div className="nav-links">
            {navItems.map(({ label, icon: Icon, action }) => (
              <Button
                key={label}
                variant="nav"
                data-active={label === "Home"}
                onClick={action}
              >
                <Icon />
                {label}
              </Button>
            ))}
          </div>

          <div className="nav-right">
            {userEmail ? (
              <Button
                variant="pill"
                className="sign-in"
                onClick={() => {
                  setUserEmail(null);
                  setAuthEmail("");
                }}
                title="Click to sign out"
              >
                <UserRound />
                {userEmail.split("@")[0]}
              </Button>
            ) : (
              <Button
                variant="pill"
                className="sign-in"
                onClick={() => {
                  setAuthMode("signin");
                  setAuthNotice("");
                  setDialog("signin");
                }}
              >
                <UserRound />
                Sign In
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="mobile-toggle"
              aria-label={menu ? "Close menu" : "Open menu"}
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              {menu ? <X /> : <Menu />}
            </Button>
          </div>

          {menu && (
            <div className="mobile-menu">
              {navItems.map(({ label, icon: Icon, action }) => (
                <Button key={label} variant="nav" onClick={action}>
                  <Icon />
                  {label}
                </Button>
              ))}
            </div>
          )}
        </nav>

        <section className="hero">
          <div className="hero-copy">
            <h1>
              tan<span>dext</span>
            </h1>
            <p className="hero-subtitle">detect ai. humanize text.</p>
            <p className="hero-description">
              Check if your text is written by AI and make it sound more human —
              naturally.
            </p>
            <div className="hero-actions">
              <Button variant="glow" onClick={openWorkspace}>
                <Search />
                Try It Now
                <ArrowRight />
              </Button>
              <Button
                variant="pill"
                onClick={() => {
                  setDialog("learn");
                }}
              >
                <BookOpen />
                Learn More
              </Button>
            </div>
          </div>
          <Transformation />
        </section>

        <section
          className="workspace"
          id="workspace"
          aria-label="AI text workspace"
        >
          <div className="workspace-header">
            <div
              className="workspace-tabs"
              role="tablist"
              aria-label="Text tools"
            >
              <Button
                variant="tab"
                role="tab"
                aria-selected={tool === "detect"}
                data-active={tool === "detect"}
                onClick={() => changeTool("detect")}
              >
                <ScanSearch />
                AI Detector
              </Button>
              <Button
                variant="tab"
                role="tab"
                aria-selected={tool === "humanize"}
                data-active={tool === "humanize"}
                onClick={() => changeTool("humanize")}
              >
                <WandSparkles />
                Humanizer
              </Button>
            </div>
          </div>

          {tool === "humanize" && (
            <div className="tone-row" aria-label="Writing tone">
              {(["Natural", "Casual", "Academic"] as const).map((t) => (
                <Button
                  variant="pill"
                  key={t}
                  aria-pressed={tone === t}
                  onClick={() => setTone(t)}
                >
                  {t}
                </Button>
              ))}
            </div>
          )}

          <div className="editor-grid">
            <div
              className="input-panel"
              style={
                highlightInput
                  ? {
                      borderColor: "var(--primary)",
                      boxShadow: "0 0 22px rgba(168, 85, 247, 0.45)",
                    }
                  : undefined
              }
            >
              <textarea
                ref={textareaRef}
                aria-label="Text to analyze or humanize"
                placeholder="Paste your text here..."
                maxLength={MAX_CHARACTERS}
                value={text}
                onChange={(e) => {
                  setText(limitText(e.target.value));
                  setError("");
                  setResult(null);
                  setRewrite("");
                }}
              />
              <div className="input-bottom">
                <span className="character-count">
                  <FileText />
                  {text.length} / 5000 characters
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                  <Button
                    variant="pill"
                    className="upload-button"
                    type="button"
                    onClick={() => void pasteFromClipboard()}
                    title="Paste from clipboard"
                    aria-label="Paste from clipboard"
                  >
                    <ClipboardPaste />
                    Paste
                  </Button>
                  <Button
                    variant="pill"
                    className="upload-button"
                    type="button"
                    onClick={clearWorkspace}
                    disabled={!text && !result && !rewrite}
                    title="Clear text"
                    aria-label="Clear text"
                  >
                    <Trash2 />
                    Clear
                  </Button>
                  <Button
                    variant="pill"
                    className="upload-button"
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInput.current?.click()}
                    title="Upload File (.txt, .md, .docx, or .pdf)"
                    aria-label="Upload File"
                    style={{ width: "31px", padding: 0, justifyContent: "center" }}
                  >
                    {uploading ? (
                      <LoaderCircle className="loading-icon" />
                    ) : (
                      <Paperclip />
                    )}
                  </Button>
                </div>
                <input
                  hidden
                  type="file"
                  ref={fileInput}
                  accept=".txt,.md,.docx,.pdf,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  onChange={(e) => {
                    void uploadFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
            </div>

            <div className="run-wrapper">
              <Button
                variant="tool"
                aria-label={tool === "detect" ? "Analyze text" : "Humanize text"}
                title={tool === "detect" ? "Analyze text" : "Humanize text"}
                disabled={busy || uploading}
                onClick={() => void runTool()}
              >
                {busy ? (
                  <LoaderCircle className="loading-icon" />
                ) : (
                  <ArrowRight />
                )}
              </Button>
            </div>

            <div className="results-panel" aria-live="polite">
              {tool === "detect" && result ? (
                <div className="detection-result">
                  <div className="score-heading">
                    <span>{result.verdict}</span>
                    <strong>{result.ai}% AI</strong>
                  </div>
                  <div className="score-bar" aria-hidden="true">
                    <div
                      className="score-ai"
                      style={{ width: `${result.ai}%` }}
                    />
                  </div>
                  <div className="score-labels">
                    <span>AI {result.ai}%</span>
                    <span>Human {result.human}%</span>
                  </div>
                  <p className="analysis-source">{result.source}</p>
                  {result.sentences?.length > 0 && (
                    <div className="sentence-feedback">
                      {result.sentences.map((s, idx) => (
                        <p key={idx}>
                          {s.text}
                          <small>{s.note}</small>
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              ) : tool === "humanize" && rewrite ? (
                <div className="rewrite-result">
                  <div>{rewrite}</div>
                  <div className="copy-row">
                    <Button
                      variant="pill"
                      size="sm"
                      onClick={() => void copyRewrite()}
                    >
                      {copied ? <Check /> : <Copy />}
                      {copied ? "Copied" : "Copy Result"}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="empty-results">
                  <FileCheck2 className="empty-icon" />
                  <h2>Your results will appear here</h2>
                  <p>Paste text or upload a file to get started.</p>
                </div>
              )}
            </div>
          </div>

          {error && (
            <p className="status-message" role="alert">
              {error}
            </p>
          )}
        </section>

        <section
          className="feature-grid"
          id="features"
          aria-label="Key features"
        >
          {features.map(({ icon: Icon, title, text: body }) => (
            <article className="feature-card" key={title}>
              <Icon />
              <div>
                <h3>{title}</h3>
                <p>{body}</p>
              </div>
            </article>
          ))}
        </section>

        <footer className="footer">
          <p>
            <strong>tandext</strong>
            {"•"}
            <em>Write Human. Stay Original.</em>
          </p>
        </footer>
      </div>

      <Dialog
        open={dialog === "signin"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120c24] text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {authMode === "signin"
                ? "Sign in to tandext"
                : "Create your tandext account"}
            </DialogTitle>
            <DialogDescription className="text-white/60">
              {authMode === "signin"
                ? "Access your private AI detection and humanization workspace."
                : "Sign up free—no credit card required."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <label className="field-label" htmlFor="auth-email">
              Email
              <input
                id="auth-email"
                type="email"
                required
                placeholder="you@example.com"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                className="modal-input"
              />
            </label>
            <label className="field-label" htmlFor="auth-password">
              Password
              <input
                id="auth-password"
                type="password"
                required
                placeholder="••••••••"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                className="modal-input"
              />
            </label>
            {authNotice && (
              <p className="text-xs text-rose-400">{authNotice}</p>
            )}
            <Button type="submit" variant="glow" className="w-full">
              {authMode === "signin" ? "Sign In" : "Create Account"}
            </Button>
            <p className="modal-note text-center">
              {authMode === "signin" ? (
                <>
                  Don&apos;t have an account?{" "}
                  <button
                    type="button"
                    className="text-purple-400 underline hover:text-purple-300"
                    onClick={() => {
                      setAuthMode("signup");
                      setAuthNotice("");
                    }}
                  >
                    Sign Up
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{" "}
                  <button
                    type="button"
                    className="text-purple-400 underline hover:text-purple-300"
                    onClick={() => {
                      setAuthMode("signin");
                      setAuthNotice("");
                    }}
                  >
                    Sign In
                  </button>
                </>
              )}
            </p>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "learn"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120c24] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>How tandext Works</DialogTitle>
            <DialogDescription className="text-white/60">
              Two purpose-built writing tools in one private workspace.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {features.map(({ icon: Icon, title, detail }) => (
              <div
                key={title}
                className="flex gap-3 rounded-xl border border-purple-500/20 bg-white/[0.03] p-3"
              >
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-purple-500/20 text-purple-300">
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="text-sm font-medium text-white">{title}</h4>
                  <p className="mt-0.5 text-xs text-white/65">{detail}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="flex justify-end">
            <Button variant="glow" onClick={openWorkspace}>
              Open Workspace
              <ArrowRight />
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "about"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120c24] text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle>About tandext</DialogTitle>
            <DialogDescription className="text-white/60">
              Write Human. Stay Original.
            </DialogDescription>
          </DialogHeader>
          <div className="dialog-body space-y-3">
            <p>
              tandext helps writers, students, and editors check drafts for
              robotic AI phrasing and polish them into natural, authentic prose.
            </p>
            <p>
              Privacy comes first: every check and rewrite happens on the fly
              without saving your text or building user profiles from your
              content.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog === "faq"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120c24] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Frequently Asked Questions</DialogTitle>
            <DialogDescription className="text-white/60">
              Quick answers about AI detection, tones, and privacy.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {faqs.map(({ q, a }) => (
              <div
                key={q}
                className="rounded-xl border border-purple-500/20 bg-white/[0.03] p-3.5"
              >
                <h4 className="text-sm font-medium text-white">{q}</h4>
                <p className="mt-1 text-xs leading-relaxed text-white/65">
                  {a}
                </p>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
