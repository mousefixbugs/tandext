import { createFileRoute } from "@tanstack/react-router";
import { useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  CircleHelp,
  Copy,
  FileCheck2,
  FileText,
  Home,
  Info,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Menu,
  Paperclip,
  ScanSearch,
  Search,
  ShieldCheck,
  Sparkles,
  Star,
  UserRound,
  WandSparkles,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Transformation, WingLogo } from "@/components/transformation";
import { detectText, humanizeText, limitText, MAX_CHARACTERS, type Detection, type Tone } from "@/lib/text-tools";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "tandext — Detect AI. Humanize Text." },
      {
        name: "description",
        content: "Check writing for AI patterns and make your text sound naturally human with tandext's private text workspace.",
      },
      { property: "og:title", content: "tandext — Detect AI. Humanize Text." },
      {
        property: "og:description",
        content: "Your private workspace for AI writing detection and natural text humanization.",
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
          <linearGradient id={bottom ? "wave-bottom" : "wave-top"} x1="0" y1="0" x2="1" y2="1">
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
          d="M-20 326C160 297 133 481 358 444S850 293 1120 428C1240 352 1349 283 1460 273M12-20C20 90 43 138 45 211M1432-10C1330 127 1200 87 1132 197"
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
  { icon: ShieldCheck, title: "Accurate Detection", text: "Find AI-generated text with high precision." },
  { icon: WandSparkles, title: "Natural Humanization", text: "Make your text sound more human and authentic." },
  { icon: Zap, title: "Fast & Easy", text: "Get results in seconds." },
  { icon: LockKeyhole, title: "100% Private", text: "Your text is never stored." },
];

const faqs = [
  {
    q: "How accurate is tandext's AI Detector?",
    a: "tandext combines neural language analysis with sentence-burstiness and rhythm checks to spot patterns common in LLM-generated text. Use scores as guidance alongside your own judgment.",
  },
  {
    q: "Does the Humanizer change the meaning of my writing?",
    a: "No. It preserves your original facts, numbers, and intent while varying sentence pacing and replacing stiff phrasing with natural wording.",
  },
  {
    q: "Is my text saved or used to train AI models?",
    a: "Never. Your text is processed in memory with no-store headers and is never saved to a database or used for training.",
  },
  {
    q: "What file formats can I upload?",
    a: "You can upload plain text (.txt) and Markdown (.md) files up to 1 MB (trimmed automatically to the 5,000-character workspace limit).",
  },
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
  const [highlightInput, setHighlightInput] = useState(false);
  const [dialog, setDialog] = useState<"signin" | "learn" | "about" | "faq" | null>(null);

  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [authError, setAuthError] = useState("");
  const [userEmail, setUserEmail] = useState<string | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  function goToWorkspace() {
    setDialog(null);
    setMenu(false);
    setHighlightInput(true);
    window.setTimeout(() => {
      document.getElementById("workspace")?.scrollIntoView({ behavior: "smooth", block: "center" });
      textareaRef.current?.focus({ preventScroll: true });
    }, 80);
    window.setTimeout(() => {
      setHighlightInput(false);
    }, 1200);
  }

  function scrollTo(id: string) {
    if (id === "workspace") {
      goToWorkspace();
      return;
    }
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
    setMenu(false);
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
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function copyRewrite() {
    if (!rewrite) return;
    try {
      await navigator.clipboard.writeText(rewrite);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy automatically. Please select and copy the text.");
    }
  }

  async function uploadFile(file: File | undefined) {
    if (!file) return;
    if (!/\.(txt|md)$/i.test(file.name)) {
      setError("Please choose a .txt or .md file.");
      return;
    }
    if (file.size > 1024 * 1024) {
      setError("Please choose a text file smaller than 1 MB.");
      return;
    }
    try {
      const content = await file.text();
      setText(limitText(content));
      setError(content.length > MAX_CHARACTERS ? "Your file was trimmed to the 5,000 character limit." : "");
      setResult(null);
      setRewrite("");
    } catch {
      setError("This file couldn't be read. Please try another file.");
    }
  }

  function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !email.includes("@")) {
      setAuthError("Please enter a valid email address.");
      return;
    }
    if (password.trim().length < 6) {
      setAuthError("Password must be at least 6 characters.");
      return;
    }
    setAuthError("");
    setUserEmail(name.trim() ? `${name.trim()} (${email.trim()})` : email.trim());
    setDialog(null);
  }

  const navItems = [
    { label: "Home", icon: Home, action: () => scrollTo("home") },
    { label: "Features", icon: Star, action: () => scrollTo("features") },
    { label: "About", icon: Info, action: () => { setDialog("about"); setMenu(false); } },
    { label: "FAQ", icon: CircleHelp, action: () => { setDialog("faq"); setMenu(false); } },
  ];

  return (
    <main className="site" id="home">
      <Aurora />
      <Aurora bottom />
      <div className="page-container">
        <nav className="navbar" aria-label="Main navigation">
          <a href="#home" className="logo-wrap" aria-label="tandext home">
            <WingLogo />
            <span className="logo-divider" />
          </a>
          <div className="nav-links">
            {navItems.map(({ label, icon: Icon, action }) => (
              <Button key={label} variant="nav" data-active={label === "Home"} onClick={action}>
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
                onClick={() => setUserEmail(null)}
                title="Click to sign out"
              >
                <UserRound />
                <span className="max-w-[120px] truncate">{userEmail.split(" ")[0]}</span>
                <LogOut className="h-3.5 w-3.5 opacity-75" />
              </Button>
            ) : (
              <Button
                variant="pill"
                className="sign-in"
                onClick={() => {
                  setAuthMode("signin");
                  setAuthError("");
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
              Check if your text is written by AI and make it sound more human — naturally.
            </p>
            <div className="hero-actions">
              <Button variant="glow" onClick={goToWorkspace}>
                <Search />
                Try It Now
                <ArrowRight />
              </Button>
              <Button variant="pill" onClick={() => setDialog("learn")}>
                <BookOpen />
                Learn More
              </Button>
            </div>
          </div>
          <Transformation />
        </section>

        <section className="workspace" id="workspace" aria-label="AI text workspace">
          <div className="workspace-header">
            <div className="workspace-tabs" role="tablist" aria-label="Text tools">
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
              {(["Natural", "Casual", "Academic"] as const).map(t => (
                <Button variant="pill" key={t} aria-pressed={tone === t} onClick={() => setTone(t)}>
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
                      borderColor: "rgba(168, 85, 247, 0.85)",
                      boxShadow: "0 0 0 2px rgba(168, 85, 247, 0.35)",
                      transition: "all 0.25s ease",
                    }
                  : { transition: "all 0.25s ease" }
              }
            >
              <textarea
                ref={textareaRef}
                aria-label="Text to analyze or humanize"
                placeholder="Paste your text here..."
                maxLength={MAX_CHARACTERS}
                value={text}
                onChange={e => {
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
                <Button variant="pill" className="upload-button" onClick={() => fileInput.current?.click()}>
                  <Paperclip />
                  Upload File
                </Button>
                <input
                  hidden
                  type="file"
                  ref={fileInput}
                  accept=".txt,.md,text/plain,text/markdown"
                  onChange={e => {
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
                disabled={busy}
                onClick={() => void runTool()}
              >
                {busy ? <LoaderCircle className="animate-spin" /> : <ArrowRight />}
              </Button>
            </div>

            <div className="output-panel">
              {tool === "detect" && result ? (
                <div className="result-view">
                  <div className="result-header">
                    <span className="verdict">{result.verdict}</span>
                    <span className="score">{result.ai}% AI</span>
                  </div>
                  <div className="meter" aria-hidden="true">
                    <div className="meter-fill" style={{ width: `${result.ai}%` }} />
                  </div>
                  <div className="meter-labels">
                    <span>AI {result.ai}%</span>
                    <span>Human {result.human}%</span>
                  </div>
                  <p className="result-source">
                    {result.source}. Estimates are not proof of authorship.
                  </p>
                  {result.sentences?.length > 0 && (
                    <div className="sentence-list">
                      {result.sentences.map((item, idx) => (
                        <div className="sentence-item" key={idx}>
                          <p>{item.text}</p>
                          <small>{item.reason}</small>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : tool === "humanize" && rewrite ? (
                <div className="result-view">
                  <div className="result-header">
                    <span className="verdict">Humanized · {tone}</span>
                    <Button variant="pill" size="sm" onClick={() => void copyRewrite()}>
                      {copied ? <Check /> : <Copy />}
                      {copied ? "Copied" : "Copy"}
                    </Button>
                  </div>
                  <div className="rewrite-text">{rewrite}</div>
                </div>
              ) : (
                <div className="empty-state">
                  <div className="empty-icon">
                    <FileCheck2 />
                  </div>
                  <h3>Your results will appear here</h3>
                  <p>Paste text or upload a file to get started.</p>
                </div>
              )}
            </div>
          </div>

          {error && (
            <p className="workspace-error" role="alert">
              {error}
            </p>
          )}
        </section>

        <section className="features-grid" id="features" aria-label="Key features">
          {features.map(({ icon: Icon, title, text: copy }) => (
            <article className="feature-card" key={title}>
              <div className="feature-icon">
                <Icon />
              </div>
              <div>
                <h3>{title}</h3>
                <p>{copy}</p>
              </div>
            </article>
          ))}
        </section>

        <footer className="footer">
          <span className="footer-line" />
          <p>
            <strong>tandext</strong> • Write Human. Stay Original.
          </p>
          <span className="footer-line" />
        </footer>
      </div>

      <Dialog open={dialog === "signin"} onOpenChange={open => !open && setDialog(null)}>
        <DialogContent className="border-purple-500/30 bg-[#110b22] text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-white">
              {authMode === "signin" ? "Sign in to tandext" : "Create your tandext account"}
            </DialogTitle>
            <DialogDescription className="text-purple-200/70">
              {authMode === "signin"
                ? "Welcome back. Access your private AI detection and humanization workspace."
                : "Sign up in seconds—no credit card required."}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAuthSubmit} className="mt-2 space-y-4">
            {authMode === "signup" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-purple-200/80">Full Name</label>
                <input
                  type="text"
                  placeholder="Alex Rivera"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  className="w-full rounded-xl border border-purple-500/25 bg-[#0a0616] px-3.5 py-2.5 text-sm text-white placeholder:text-purple-300/35 focus:border-purple-400 focus:outline-none"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-purple-200/80">Email</label>
              <input
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                className="w-full rounded-xl border border-purple-500/25 bg-[#0a0616] px-3.5 py-2.5 text-sm text-white placeholder:text-purple-300/35 focus:border-purple-400 focus:outline-none"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-purple-200/80">Password</label>
              <input
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={e => setPassword(e.target.value)}
                className="w-full rounded-xl border border-purple-500/25 bg-[#0a0616] px-3.5 py-2.5 text-sm text-white placeholder:text-purple-300/35 focus:border-purple-400 focus:outline-none"
              />
            </div>
            {authError && <p className="text-xs text-rose-400">{authError}</p>}
            <Button type="submit" variant="glow" className="w-full justify-center">
              {authMode === "signin" ? "Sign In" : "Create Account"}
            </Button>
            <p className="text-center text-xs text-purple-200/65">
              {authMode === "signin" ? "Don't have an account? " : "Already have an account? "}
              <button
                type="button"
                onClick={() => {
                  setAuthMode(authMode === "signin" ? "signup" : "signin");
                  setAuthError("");
                }}
                className="font-medium text-purple-400 underline-offset-2 hover:underline"
              >
                {authMode === "signin" ? "Sign Up" : "Sign In"}
              </button>
            </p>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "learn"} onOpenChange={open => !open && setDialog(null)}>
        <DialogContent className="border-purple-500/30 bg-[#110b22] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-white">How tandext Works</DialogTitle>
            <DialogDescription className="text-purple-200/70">
              Two purpose-built writing tools in one private workspace.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 space-y-3 text-sm text-purple-100/85">
            {features.map(({ icon: Icon, title, text: desc }) => (
              <div
                key={title}
                className="flex items-start gap-3 rounded-xl border border-purple-500/20 bg-[#0a0616]/80 p-3.5"
              >
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-purple-500/15 text-purple-400">
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="font-semibold text-white">{title}</h4>
                  <p className="text-xs text-purple-200/70">{desc}</p>
                </div>
              </div>
            ))}
            <div className="pt-2 text-right">
              <Button variant="glow" onClick={goToWorkspace}>
                Open Workspace <ArrowRight />
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "about"} onOpenChange={open => !open && setDialog(null)}>
        <DialogContent className="border-purple-500/30 bg-[#110b22] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-white">About tandext</DialogTitle>
            <DialogDescription className="text-purple-200/70">
              Built for writers, students, and editors who value authentic human voice.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 space-y-3 text-sm leading-relaxed text-purple-100/85">
            <p>
              <strong className="text-purple-400">tandext</strong> helps you inspect drafts for repetitive AI patterns
              and refine stiff machine-sounding prose into clear, natural writing across Natural, Casual, and Academic
              tones.
            </p>
            <p>
              Privacy comes first: your text is processed on the fly and is never stored, logged, or shared.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "faq"} onOpenChange={open => !open && setDialog(null)}>
        <DialogContent className="border-purple-500/30 bg-[#110b22] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-white">Frequently Asked Questions</DialogTitle>
            <DialogDescription className="text-purple-200/70">
              Quick answers about detection, humanization, and privacy.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {faqs.map(({ q, a }) => (
              <div key={q} className="rounded-xl border border-purple-500/20 bg-[#0a0616]/80 p-3.5">
                <h4 className="text-sm font-semibold text-white">{q}</h4>
                <p className="mt-1 text-xs leading-relaxed text-purple-200/75">{a}</p>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </main>
  );
}
