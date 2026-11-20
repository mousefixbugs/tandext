import { Cpu, UserRound } from "lucide-react";

export function WingLogo() {
  return <svg className="wing-logo" viewBox="0 0 64 64" aria-label="tandext" role="img"><defs><linearGradient id="wing" x1="0" y1="1" x2="1" y2="0"><stop stopColor="var(--primary)"/><stop offset="1" stopColor="var(--illustration-light)"/></linearGradient></defs><path fill="url(#wing)" d="M4 22 20 12l15 1L48 5l-6 12 17-7-9 17-14 8 12-1-14 11 10 4-16 8c-13-1-15-10-13-23l3-12z"/><path d="M28 48c0-13 8-24 22-33M29 34l10-3" fill="none" stroke="var(--background)" strokeWidth="3"/></svg>;
}

export function Transformation() {
  return <div className="transformation" role="img" aria-label="AI-generated text transforming into human writing">
    <svg className="orbit-art" viewBox="0 0 620 290" aria-hidden="true"><defs><linearGradient id="orbit"><stop stopColor="var(--primary)" stopOpacity=".1"/><stop offset=".5" stopColor="var(--primary)"/><stop offset="1" stopColor="var(--primary)" stopOpacity=".2"/></linearGradient><linearGradient id="arrow"><stop stopColor="var(--primary)"/><stop offset="1" stopColor="var(--illustration-light)"/></linearGradient></defs><ellipse cx="300" cy="145" rx="270" ry="82" transform="rotate(-14 300 145)" fill="none" stroke="url(#orbit)"/><ellipse cx="308" cy="150" rx="246" ry="104" transform="rotate(12 308 150)" fill="none" stroke="url(#orbit)" opacity=".3"/><path d="M280 146q42-35 78 1l-7-21 26 28-39 1 14-8q-36-23-72-1" fill="url(#arrow)"/><g className="sparkle-stars" fill="var(--illustration-light)"><path d="m78 200 3-9 3 9 9 3-9 3-3 9-3-9-9-3zM567 90l4-13 4 13 13 4-13 4-4 13-4-13-13-4zM547 116l3-8 3 8 8 3-8 3-3 8-3-8-8-3z"/><circle cx="64" cy="101" r="2"/><circle cx="474" cy="54" r="2"/></g></svg>
    <div className="illustrated-document ai-document"><div className="doc-top"><div className="doc-lines"><i/><i/><i/></div><div className="chip"><Cpu/><span>AI</span></div></div><div className="doc-lines bottom-lines"><i/><i/><i/></div></div>
    <div className="illustrated-document human-document"><div className="doc-top"><div className="profile"><UserRound/></div><div className="doc-lines"><i/><i/><i/></div></div><div className="doc-lines bottom-lines"><i/><i/><i/></div></div>
  </div>;
}