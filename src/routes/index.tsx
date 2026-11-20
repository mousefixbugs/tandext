import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpen, Check, CircleHelp, Copy, FileCheck2, FileText, Home, Info, KeyRound, LoaderCircle, LockKeyhole, Menu, Paperclip, ScanSearch, Search, Settings2, ShieldCheck, Sparkles, Star, UserRound, WandSparkles, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Transformation, WingLogo } from "@/components/transformation";
import { detectText, humanizeText, limitText, MAX_CHARACTERS, type Detection, type Tone } from "@/lib/text-tools";

export const Route = createFileRoute("/")({
  head: () => ({ meta: [
    { title: "tandext — Detect AI. Humanize Text." },
    { name: "description", content: "Check writing for AI patterns and make your text sound naturally human with tandext's private text workspace." },
    { property: "og:title", content: "tandext — Detect AI. Humanize Text." },
    { property: "og:description", content: "Your private workspace for AI writing detection and natural text humanization." },
    { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary_large_image" },
  ] }),
  component: Index,
});

function Aurora({ bottom = false }: { bottom?: boolean }) {
  return <div className={`aurora ${bottom ? "aurora-bottom" : ""}`} aria-hidden="true"><svg viewBox="0 0 1440 500" preserveAspectRatio="none"><defs><linearGradient id={bottom ? "wave-bottom" : "wave-top"} x1="0" y1="0" x2="1" y2="1"><stop stopColor="var(--primary)"/><stop offset=".3" stopColor="var(--accent)"/><stop offset=".65" stopColor="var(--background)"/><stop offset="1" stopColor="var(--primary)"/></linearGradient><filter id={bottom ? "soft-bottom" : "soft-top"}><feGaussianBlur stdDeviation="12"/></filter></defs><path d="M-50-20H480C350 100 172 75 42 227L-50 290ZM1470-20H1390C1300 120 1150 75 1130 209 1270 149 1370 130 1470 65ZM-40 315C174 279 105 491 352 435S850 269 1140 416C1303 270 1368 288 1480 245V345C1260 344 1290 460 1100 462S766 331 540 444 123 519-40 399Z" fill={`url(#${bottom ? "wave-bottom" : "wave-top"})`}/><path d="M-20 326C160 297 133 481 358 444S850 293 1120 428C1240 352 1349 283 1460 273M12-20C-20 90 43 138 45 211M1432-10C1330 127 1200 87 1132 197" fill="none" stroke="var(--primary)" strokeWidth="7" filter={`url(#${bottom ? "soft-bottom" : "soft-top"})`}/></svg></div>;
}

const features = [
  { icon: ShieldCheck, title: "Accurate Detection", text: "Find AI-generated text with high precision." },
  { icon: WandSparkles, title: "Natural Humanization", text: "Make your text sound more human and authentic." },
  { icon: Zap, title: "Fast & Easy", text: "Get results in seconds." },
  { icon: LockKeyhole, title: "100% Private", text: "Your text is never stored." },
];

function Index() {
  const [tool, setTool] = useState<"detect" | "humanize">("detect");
  const [text, setText] = useState("");
  const [tone, setTone] = useState<Tone>("Natural");
  const [result, setResult] = useState<Detection | null>(null);
  const [rewrite, setRewrite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<"settings" | "signin" | "about" | "faq" | null>(null);
  const [gemini, setGemini] = useState("");
  const [huggingFace, setHuggingFace] = useState("");
  const [saveKeys, setSaveKeys] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => { try { const keys = JSON.parse(localStorage.getItem("tandext-keys") ?? "{}"); setGemini(keys.gemini ?? ""); setHuggingFace(keys.huggingFace ?? ""); setSaveKeys(Boolean(keys.gemini || keys.huggingFace)); } catch { /* Storage may be unavailable. */ } }, []);

  function scrollTo(id: string) { document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }); setMenu(false); }
  function changeTool(next: "detect" | "humanize") { setTool(next); setError(""); }
  async function runTool() {
    if (!text.trim()) { setError("Paste some text or upload a file to get started."); return; }
    if (tool === "humanize" && !gemini) { setError("Add your Gemini API key to start humanizing."); setDialog("settings"); return; }
    setBusy(true); setError(""); setCopied(false);
    try { if (tool === "detect") { setResult(await detectText(text, huggingFace)); } else { setRewrite(await humanizeText(text, tone, gemini)); } }
    catch (err) { setError(err instanceof Error ? err.message : "Something went wrong. Please try again."); }
    finally { setBusy(false); }
  }
  async function uploadFile(file: File | undefined) {
    if (!file) return;
    if (!/\.(txt|md)$/i.test(file.name)) { setError("Please choose a .txt or .md file."); return; }
    if (file.size > 1024 * 1024) { setError("Please choose a text file smaller than 1 MB."); return; }
    try { const content = await file.text(); setText(limitText(content)); setError(content.length > MAX_CHARACTERS ? "Your file was trimmed to the 5,000 character limit." : ""); setResult(null); setRewrite(""); } catch { setError("This file couldn't be read. Please try another file."); }
  }
  function saveSettings() {
    try { if (saveKeys) localStorage.setItem("tandext-keys", JSON.stringify({ gemini: gemini.trim(), huggingFace: huggingFace.trim() })); else localStorage.removeItem("tandext-keys"); setGemini(gemini.trim()); setHuggingFace(huggingFace.trim()); setSettingsSaved(true); setDialog(null); setError(""); } catch { setError("Your browser couldn't save the keys. They are available for this session."); setDialog(null); }
  }
  const navItems = [{ label: "Home", icon: Home, action: () => scrollTo("home") }, { label: "Features", icon: Star, action: () => scrollTo("features") }, { label: "About", icon: Info, action: () => { setDialog("about"); setMenu(false); } }, { label: "FAQ", icon: CircleHelp, action: () => { setDialog("faq"); setMenu(false); } }];

  return <main className="site" id="home"><Aurora/><Aurora bottom/><div className="page-container">
    <nav className="navbar" aria-label="Main navigation"><a href="#home" className="logo-wrap" aria-label="tandext home"><WingLogo/><span className="logo-divider"/></a><div className="nav-links">{navItems.map(({ label, icon: Icon, action }) => <Button key={label} variant="nav" data-active={label === "Home"} onClick={action}><Icon/>{label}</Button>)}</div><div className="nav-right"><Button variant="pill" className="sign-in" onClick={() => setDialog("signin")}><UserRound/>Sign In</Button><Button variant="ghost" size="icon" className="mobile-toggle" aria-label={menu ? "Close menu" : "Open menu"} aria-expanded={menu} onClick={() => setMenu(!menu)}>{menu ? <X/> : <Menu/>}</Button></div>{menu && <div className="mobile-menu">{navItems.map(({ label, icon: Icon, action }) => <Button key={label} variant="nav" onClick={action}><Icon/>{label}</Button>)}</div>}</nav>
    <section className="hero"><div className="hero-copy"><h1>tan<span>dext</span></h1><p className="hero-subtitle">detect ai. humanize text.</p><p className="hero-description">Check if your text is written by AI and make it sound more human — naturally.</p><div className="hero-actions"><Button variant="glow" onClick={() => scrollTo("workspace")}><Search/>Try It Now<ArrowRight/></Button><Button variant="pill" onClick={() => scrollTo("features")}><BookOpen/>Learn More</Button></div></div><Transformation/></section>
    <section className="workspace" id="workspace" aria-label="AI text workspace"><div className="workspace-header"><div className="workspace-tabs" role="tablist" aria-label="Text tools"><Button variant="tab" role="tab" aria-selected={tool === "detect"} data-active={tool === "detect"} onClick={() => changeTool("detect")}><ScanSearch/>AI Detector</Button><Button variant="tab" role="tab" aria-selected={tool === "humanize"} data-active={tool === "humanize"} onClick={() => changeTool("humanize")}><WandSparkles/>Humanizer</Button></div><Button variant="ghost" size="icon" className="settings-trigger" title={settingsSaved ? "API keys saved · Settings" : "API key settings"} aria-label="API key settings" onClick={() => setDialog("settings")}><Settings2/></Button></div>
    {tool === "humanize" && <div className="tone-row" aria-label="Writing tone">{(["Natural", "Casual", "Academic"] as const).map(t => <Button variant="pill" key={t} aria-pressed={tone === t} onClick={() => setTone(t)}>{t}</Button>)}</div>}
    <div className="editor-grid"><div className="input-panel"><textarea aria-label="Text to analyze or humanize" placeholder="Paste your text here..." maxLength={MAX_CHARACTERS} value={text} onChange={e => { setText(limitText(e.target.value)); setError(""); setResult(null); setRewrite(""); }}/><div className="input-bottom"><span className="character-count"><FileText/>{text.length} / 5000 characters</span><Button variant="pill" className="upload-button" onClick={() => fileInput.current?.click()}><Paperclip/>Upload File</Button><input hidden type="file" ref={fileInput} accept=".txt,.md,text/plain,text/markdown" onChange={e => { void uploadFile(e.target.files?.[0]); e.target.value = ""; }}/></div></div><div className="run-wrapper"><Button variant="tool" aria-label={tool === "detect" ? "Analyze text" : "Humanize text"} title={tool === "detect" ? "Analyze text" : "Humanize text"} disabled={busy} onClick={() => void runTool()}>{busy ? <LoaderCircle className="loading-icon"/> : <ArrowRight/>}</Button></div><div className="results-panel" aria-live="polite" aria-busy={busy}>
    {busy ? <div className="empty-results"><LoaderCircle className="empty-icon loading-icon"/><h2>{tool === "detect" ? "Analyzing your text…" : "Finding a more natural voice…"}</h2></div> : tool === "detect" && result ? <div className="detection-result"><div className="score-heading"><span>{result.ai >= 60 ? "Likely AI-written" : result.ai >= 40 ? "Mixed writing patterns" : "Likely human-written"}</span><strong>{result.ai}% AI</strong></div><div className="score-bar"><svg className="score-ai" width={`${result.ai}%`} height="8" aria-hidden="true"/></div><div className="score-labels"><span>AI {result.ai}%</span><span>Human {result.human}%</span></div><p className="analysis-source">{result.source}. Estimates are not proof of authorship.</p><div className="sentence-feedback">{result.feedback.map((f, i) => <p key={i}>{f.sentence}<small>{f.note}</small></p>)}</div></div> : tool === "humanize" && rewrite ? <div className="rewrite-result">{rewrite}<div className="copy-row"><Button variant="pill" size="sm" onClick={async () => { try { await navigator.clipboard.writeText(rewrite); setCopied(true); } catch { setError("Copy isn't available. Select the result and copy it manually."); } }}>{copied ? <Check/> : <Copy/>}{copied ? "Copied" : "Copy Result"}</Button></div></div> : <div className="empty-results"><FileCheck2 className="empty-icon"/><h2>Your results will appear here</h2><p>Paste text or upload a file to get started.</p></div>}
    </div></div>{error && <p className="status-message" role="alert">{error}</p>}</section>
    <section className="feature-grid" id="features" aria-label="Features">{features.map(({ icon: Icon, title, text: description }) => <article className="feature-card" key={title}><Icon/><div><h3>{title}</h3><p>{description}</p></div></article>)}</section>
    <footer className="footer"><p><strong>tandext</strong><span>•</span><em>Write Human. Stay Original.</em></p></footer>
  </div>
  <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null); }}><DialogContent className="max-w-[calc(100%-32px)] sm:max-w-md"><DialogHeader><DialogTitle>{dialog === "settings" ? "Your AI connections" : dialog === "signin" ? "Sign in to tandext" : dialog === "about" ? "About tandext" : "Frequently asked questions"}</DialogTitle><DialogDescription>{dialog === "settings" ? "Bring your own keys. Local detection always works without them." : dialog === "signin" ? "Your writing workspace is ready — no account needed." : dialog === "about" ? "Write Human. Stay Original." : "A little clarity, before you start."}</DialogDescription></DialogHeader>
  {dialog === "settings" && <><label className="field-label">Google Gemini API key<input className="modal-input" type="password" autoComplete="off" value={gemini} onChange={e => setGemini(e.target.value)} placeholder="Paste your Gemini API key"/></label><label className="field-label">Hugging Face token<input className="modal-input" type="password" autoComplete="off" value={huggingFace} onChange={e => setHuggingFace(e.target.value)} placeholder="Paste your Hugging Face token"/></label><p className="modal-note">Get a key from <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a> or a token from <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer">Hugging Face</a>. Provider availability and free quotas vary. Text is sent only to the provider you use.</p><label className="flex items-start gap-2 text-xs text-muted-foreground"><input type="checkbox" checked={saveKeys} onChange={e => setSaveKeys(e.target.checked)}/>Remember keys on this device. Browser storage is not encrypted; avoid shared devices.</label><Button variant="glow" onClick={saveSettings}><KeyRound/>Save settings</Button></>}
  {dialog === "signin" && <><div className="dialog-body">Account sign-in is not connected in this preview. You can detect text, upload files, and use your own AI keys without an account.</div><Button variant="glow" onClick={() => { setDialog(null); scrollTo("workspace"); }}>Continue to workspace<ArrowRight/></Button></>}
  {dialog === "about" && <div className="dialog-body">tandext brings AI writing detection and natural rewriting into one private workspace. Local detection checks sentence rhythm and word variety on your device. Humanization uses your own Gemini key; your text is not saved by tandext.</div>}
  {dialog === "faq" && <div className="dialog-body"><h3 className="text-foreground font-medium">Is AI detection definitive?</h3><p>No. Local results are writing-pattern estimates, not proof. Short texts, edited AI text, and formal writing can produce inaccurate results.</p><h3 className="text-foreground font-medium mt-4">Do I need an API key?</h3><p>Local detection works immediately. Humanization requires a Gemini key. A Hugging Face token enables remote detection when the model is available.</p><h3 className="text-foreground font-medium mt-4">Is my writing stored?</h3><p>tandext does not store your text. Using a connected AI provider sends your text to that service under its own privacy policy.</p></div>}
  </DialogContent></Dialog></main>;
}
