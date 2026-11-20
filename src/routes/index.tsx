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
  Menu,
  Paperclip,
  ScanSearch,
  Search,
  ShieldCheck,
  Star,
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
      "Paste up to 5,000 characters or upload a .txt / .md file and transform your draft in one click.",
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
    q: "How does tandext detect AI-generated text?",
    a: "tandext analyzes linguistic predictability, sentence-length variance, and structural markers using neural classification paired with statistical burstiness metrics.",
  },
  {
    q: "Will the Humanizer change the facts in my writing?",
    a: "No. All three modes (Natural, Casual, and Academic) preserve your original facts, names, numbers, and core meaning while improving flow and variety.",
  },
  {
    q: "Is my submitted text saved anywhere?",
    a: "Never. Your text is processed in memory for your active session only and is never logged or stored in a database.",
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
  const [dialog, setDialog] = useState<
    "signin" | "about" | "faq" | "learn" | null
  >(null);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authName, setAuthName] = useState("");
  const [signedInUser, setSignedInUser] = useState<string | null>(null);
  const [authError, setAuthError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  function scrollTo(id: string) {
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
      setError(
        err instanceof Error
          ? err.message
          : "Something went wrong. Please try again."
      );
    } finally {
      setBusy(false);
    }
  }

  async function copyRewrite() {
    if (!rewrite) return;
    try {
      await navigator.clipboard.writeText(rewrite);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy text automatically. Please select and copy manually.");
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
      setError(
        content.length > MAX_CHARACTERS
          ? "Your file was trimmed to the 5,000 character limit."
          : ""
      );
      setResult(null);
      setRewrite("");
    } catch {
      setError("This file couldn't be read. Please try another file.");
    }
  }

  function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!authEmail.trim() || !authPassword.trim()) {
      setAuthError("Please enter both your email and password.");
      return;
    }
    const displayName =
      authName.trim() || authEmail.split("@")[0] || "Member";
    setSignedInUser(displayName);
    setAuthError("");
    setDialog(null);
  }

  const navItems = [
    { label: "Home", icon: Home, action: () => scrollTo("home") },
    { label: "Features", icon: Star, action: () => scrollTo("features") },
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
            {signedInUser ? (
              <Button
                variant="pill"
                className="sign-in"
                onClick={() => {
                  setSignedInUser(null);
                }}
                title="Click to sign out"
              >
                <UserRound />
                {signedInUser}
              </Button>
            ) : (
              <Button
                variant="pill"
                className="sign-in"
                onClick={() => {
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
              Check if your text is written by AI and make it sound more human —
              naturally.
            </p>
            <div className="hero-actions">
              <Button variant="glow" onClick={() => scrollTo("workspace")}>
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
            <div className="input-panel">
              <textarea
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
                <Button
                  variant="pill"
                  className="upload-button"
                  onClick={() => fileInput.current?.click()}
                >
                  <Paperclip />
                  Upload File
                </Button>
                <input
                  hidden
                  type="file"
                  ref={fileInput}
                  accept=".txt,.md,text/plain,text/markdown"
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
                aria-label={
                  tool === "detect" ? "Analyze text" : "Humanize text"
                }
                title={tool === "detect" ? "Analyze text" : "Humanize text"}
                disabled={busy}
                onClick={() => void runTool()}
              >
                {busy ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <ArrowRight />
                )}
              </Button>
            </div>

            <div
              className="output-panel flex flex-col justify-between min-h-[260px]"
              aria-live="polite"
            >
              {tool === "detect" && result ? (
                <div className="result-content space-y-4">
                  <div className="result-header flex items-center justify-between gap-3">
                    <span className="verdict font-semibold text-white">
                      {result.verdict}
                    </span>
                    <span className="score-badge text-lg font-bold text-purple-400">
                      {result.ai}% AI
                    </span>
                  </div>

                  <div className="meter-wrap space-y-1.5">
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-purple-500 transition-all duration-500"
                        style={{ width: `${result.ai}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-xs text-purple-200/80">
                      <span>AI {result.ai}%</span>
                      <span>Human {result.human}%</span>
                    </div>
                  </div>

                  {result.source && (
                    <p className="text-xs text-purple-300/70">
                      {result.source}
                    </p>
                  )}

                  {result.sentences && result.sentences.length > 0 && (
                    <div className="max-h-44 space-y-2 overflow-y-auto pr-1 text-xs">
                      {result.sentences.map((s, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-purple-500/20 bg-white/[0.03] p-2.5"
                        >
                          <p className="text-white/90">{s.text}</p>
                          {s.reason && (
                            <p className="mt-1 text-purple-300/70">
                              {s.reason}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : tool === "humanize" && rewrite ? (
                <div className="flex h-full flex-col justify-between gap-4">
                  <div className="max-h-60 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-white/90 pr-1">
                    {rewrite}
                  </div>
                  <div className="flex justify-end border-t border-purple-500/20 pt-3">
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
                <div className="empty-state flex flex-1 flex-col items-center justify-center text-center py-10 px-4">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-purple-500/30 bg-purple-500/10 text-purple-400">
                    <FileCheck2 className="h-6 w-6" />
                  </div>
                  <p className="text-sm font-semibold text-white">
                    Your results will appear here
                  </p>
                  <p className="mt-1 text-xs text-purple-200/70">
                    Paste text or upload a file to get started.
                  </p>
                </div>
              )}
            </div>
          </div>

          {error && (
            <p className="mt-3 text-sm text-rose-400" role="alert">
              {error}
            </p>
          )}
        </section>

        <section
          id="features"
          aria-label="Key features"
          className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          {features.map(({ icon: Icon, title, text: desc }) => (
            <div
              key={title}
              className="flex items-start gap-3.5 rounded-2xl border border-purple-500/25 bg-[#110b22]/85 p-5 backdrop-blur-md transition hover:border-purple-400/50"
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-purple-500/30 bg-purple-500/15 text-purple-400">
                <Icon className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-white">{title}</h2>
                <p className="mt-1 text-xs leading-relaxed text-purple-200/70">
                  {desc}
                </p>
              </div>
            </div>
          ))}
        </section>

        <footer className="mt-12 flex items-center justify-center gap-4 pb-8 text-xs text-purple-200/70">
          <span className="h-px flex-1 bg-gradient-to-r from-transparent to-purple-500/30" />
          <p>
            <span className="font-semibold text-purple-400">tandext</span>{" "}
            &bull; Write Human. Stay Original.
          </p>
          <span className="h-px flex-1 bg-gradient-to-l from-transparent to-purple-500/30" />
        </footer>
      </div>

      {/* Sign In / Sign Up Modal */}
      <Dialog
        open={dialog === "signin"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120b24] text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              {authMode === "signin"
                ? "Welcome back to tandext"
                : "Create your tandext account"}
            </DialogTitle>
            <DialogDescription className="text-purple-200/70">
              {authMode === "signin"
                ? "Sign in to access your workspace preferences."
                : "Sign up in seconds—no credit card required."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleAuthSubmit} className="space-y-4 pt-2">
            {authMode === "signup" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-purple-200">
                  Full Name
                </label>
                <input
                  type="text"
                  placeholder="Alex Morgan"
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  className="w-full rounded-xl border border-purple-500/30 bg-white/5 px-3.5 py-2.5 text-sm text-white placeholder:text-purple-300/40 focus:border-purple-400 focus:outline-none"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-purple-200">
                Email Address
              </label>
              <input
                type="email"
                placeholder="you@example.com"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                className="w-full rounded-xl border border-purple-500/30 bg-white/5 px-3.5 py-2.5 text-sm text-white placeholder:text-purple-300/40 focus:border-purple-400 focus:outline-none"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-purple-200">
                Password
              </label>
              <input
                type="password"
                placeholder="••••••••"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                className="w-full rounded-xl border border-purple-500/30 bg-white/5 px-3.5 py-2.5 text-sm text-white placeholder:text-purple-300/40 focus:border-purple-400 focus:outline-none"
              />
            </div>

            {authError && (
              <p className="text-xs text-rose-400">{authError}</p>
            )}

            <Button type="submit" variant="glow" className="w-full">
              {authMode === "signin" ? "Sign In" : "Create Account"}
            </Button>

            <p className="text-center text-xs text-purple-200/70">
              {authMode === "signin" ? (
                <>
                  Don&apos;t have an account?{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode("signup");
                      setAuthError("");
                    }}
                    className="font-semibold text-purple-400 hover:underline"
                  >
                    Sign Up
                  </button>
                </>
              ) : (
                <>
                  Already have an account?{" "}
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode("signin");
                      setAuthError("");
                    }}
                    className="font-semibold text-purple-400 hover:underline"
                  >
                    Sign In
                  </button>
                </>
              )}
            </p>
          </form>
        </DialogContent>
      </Dialog>

      {/* Learn More Modal */}
      <Dialog
        open={dialog === "learn"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120b24] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              How tandext Works
            </DialogTitle>
            <DialogDescription className="text-purple-200/70">
              Two purpose-built writing tools in one private workspace.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            {features.map(({ icon: Icon, title, detail }) => (
              <div
                key={title}
                className="flex items-start gap-3 rounded-xl border border-purple-500/20 bg-white/[0.03] p-3.5"
              >
                <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-purple-500/15 text-purple-400">
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">{title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-purple-200/75">
                    {detail}
                  </p>
                </div>
              </div>
            ))}
          </div>
          <div className="flex justify-end pt-2">
            <Button
              variant="glow"
              onClick={() => {
                setDialog(null);
                scrollTo("workspace");
              }}
            >
              Open Workspace
              <ArrowRight />
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* About Modal */}
      <Dialog
        open={dialog === "about"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120b24] text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              About tandext
            </DialogTitle>
            <DialogDescription className="text-purple-200/70">
              Write Human. Stay Original.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm leading-relaxed text-purple-100/85">
            <p>
              <strong>tandext</strong> helps students, writers, and teams check
              drafts for robotic AI patterns and refine them so they read
              naturally.
            </p>
            <p>
              Built with privacy first, every check and rewrite runs on the fly
              without saving your documents.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* FAQ Modal */}
      <Dialog
        open={dialog === "faq"}
        onOpenChange={(open) => !open && setDialog(null)}
      >
        <DialogContent className="border-purple-500/30 bg-[#120b24] text-white sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold">
              Frequently Asked Questions
            </DialogTitle>
            <DialogDescription className="text-purple-200/70">
              Quick answers about detection, humanization, and privacy.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-80 space-y-3 overflow-y-auto pr-1 pt-2">
            {faqs.map(({ q, a }) => (
              <div
                key={q}
                className="rounded-xl border border-purple-500/20 bg-white/[0.03] p-3.5"
              >
                <h3 className="text-sm font-semibold text-white">{q}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-purple-200/75">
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
