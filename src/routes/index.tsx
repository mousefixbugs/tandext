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
    q: "Is my text saved or used to train AI models?",
    a: "No. All detection and humanization requests run with no-store cache headers and are never written to any database.",
  },
  {
    q: "What file formats can I upload?",
    a: "You can upload plain text (.txt) and Markdown (.md) files up to 1 MB (trimmed automatically to the 5,000-character workspace limit).",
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

  function openWorkspace() {
    setDialog(null);
    setMenu(false);
    setHighlightInput(true);
    requestAnimationFrame(() => {
      document
        .getElementById("workspace")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      textareaRef.current?.focus({ preventScroll: true });
    });
    window.setTimeout(() => setHighlightInput(false), 1200);
  }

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
        <header
          style={{
            position: "relative",
            zIndex: 40,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            width: "100%",
            marginBottom: "2rem",
            padding: "0.65rem 1.15rem",
            borderRadius: "9999px",
            border: "1px solid rgba(168, 85, 247, 0.25)",
            backgroundColor: "rgba(17, 11, 34, 0.85)",
            backdropFilter: "blur(16px)",
          }}
          aria-label="Main navigation"
        >
          <a
            href="#home"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.75rem",
              textDecoration: "none",
            }}
            aria-label="tandext home"
          >
            <WingLogo />
            <span
              style={{
                display: "inline-block",
                width: "1px",
                height: "22px",
                backgroundColor: "rgba(255, 255, 255, 0.15)",
              }}
            />
          </a>

          <div className="hidden md:flex items-center gap-2">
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

          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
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
              className="md:hidden text-white"
              aria-label={menu ? "Close menu" : "Open menu"}
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              {menu ? <X /> : <Menu />}
            </Button>
          </div>

          {menu && (
            <div
              style={{
                position: "absolute",
                top: "calc(100% + 0.5rem)",
                left: 0,
                right: 0,
                zIndex: 50,
                display: "flex",
                flexDirection: "column",
                gap: "0.25rem",
                padding: "0.75rem",
                borderRadius: "1rem",
                border: "1px solid rgba(168, 85, 247, 0.3)",
                backgroundColor: "#110b22",
              }}
            >
              {navItems.map(({ label, icon: Icon, action }) => (
                <Button
                  key={label}
                  variant="nav"
                  className="w-full justify-start"
                  onClick={action}
                >
                  <Icon />
                  {label}
                </Button>
              ))}
            </div>
          )}
        </header>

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
                  scrollTo("features");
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

          <div
            className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-4 items-stretch"
          >
            <div
              className={`input-panel h-full transition-shadow duration-300 ${
                highlightInput
                  ? "ring-2 ring-purple-400 shadow-[0_0_24px_rgba(168,85,247,0.45)]"
                  : ""
              }`}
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

            <div className="flex items-center justify-center py-1 lg:py-0 lg:px-1">
              <Button
                variant="tool"
                aria-label={tool === "detect" ? "Analyze text" : "Humanize text"}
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
              className="min-h-[290px] h-full rounded-2xl border border-purple-500/25 bg-[#0e091d]/85 p-5 flex flex-col justify-between"
              aria-live="polite"
            >
              {tool === "detect" && result ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-white">
                      {result.verdict}
                    </span>
                    <span className="text-lg font-bold text-purple-400">
                      {result.ai}% AI
                    </span>
                  </div>

                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-purple-500 transition-all duration-500"
                      style={{ width: `${result.ai}%` }}
                    />
                  </div>

                  <div className="flex justify-between text-xs text-white/60">
                    <span>AI {result.ai}%</span>
                    <span>Human {result.human}%</span>
                  </div>

                  <p className="text-xs text-white/45">{result.source}</p>

                  {result.sentences?.length > 0 && (
                    <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
                      {result.sentences.map((s, idx) => (
                        <div
                          key={idx}
                          className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5 text-xs"
                        >
                          <p className="text-white/90">{s.text}</p>
                          <p className="mt-1 text-white/45">{s.note}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : tool === "humanize" && rewrite ? (
                <div className="flex h-full flex-col justify-between gap-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-purple-300">
                      Humanized ({tone})
                    </span>
                    <Button
                      variant="pill"
                      size="sm"
                      onClick={() => void copyRewrite()}
                    >
                      {copied ? <Check /> : <Copy />}
                      {copied ? "Copied" : "Copy Result"}
                    </Button>
                  </div>
                  <div className="max-h-60 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-white/90">
                    {rewrite}
                  </div>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center text-center px-4 py-8">
                  <FileCheck2 className="mb-3 h-11 w-11 text-purple-400/80" />
                  <h2 className="text-base font-semibold text-white">
                    Your results will appear here
                  </h2>
                  <p className="mt-1.5 text-xs text-white/50">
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
          className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
          id="features"
          aria-label="Key features"
        >
          {features.map(({ icon: Icon, title, text: body }) => (
            <article
              className="flex items-start gap-3.5 rounded-2xl border border-purple-500/25 bg-[#110b22]/85 p-5 transition-colors hover:border-purple-400/50"
              key={title}
            >
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-purple-500/15 text-purple-400">
                <Icon className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">{title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-white/55">
                  {body}
                </p>
              </div>
            </article>
          ))}
        </section>

        <footer className="mt-14 mb-8 flex items-center gap-4 text-xs text-white/50">
          <span className="h-px flex-1 bg-white/10" />
          <p className="shrink-0">
            <span className="font-semibold text-purple-400">tandext</span>
            {" • Write Human. Stay Original."}
          </p>
          <span className="h-px flex-1 bg-white/10" />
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
            <div className="space-y-1.5">
              <label className="text-xs text-white/70" htmlFor="auth-email">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                placeholder="you@example.com"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                className="w-full rounded-xl border border-purple-500/30 bg-black/40 px-3.5 py-2.5 text-sm text-white outline-none focus:border-purple-400"
              />
            </div>
            <div className="space-y-1.5">
              <label
                className="text-xs text-white/70"
                htmlFor="auth-password"
              >
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                placeholder="••••••••"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                className="w-full rounded-xl border border-purple-500/30 bg-black/40 px-3.5 py-2.5 text-sm text-white outline-none focus:border-purple-400"
              />
            </div>
            {authNotice && (
              <p className="text-xs text-rose-400">{authNotice}</p>
            )}
            <Button type="submit" variant="glow" className="w-full">
              {authMode === "signin" ? "Sign In" : "Create Account"}
            </Button>
            <p className="text-center text-xs text-white/60">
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
          <div className="space-y-3 text-sm text-white/75">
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
