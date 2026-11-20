# Welcome to your Lovable project

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Open your project in the [Lovable editor](https://lovable.dev) and keep building.

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: connect the project to GitHub and every change made in Lovable is committed straight to your repository.
- **Full ownership**: this code is yours. Push to your repository and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

## Built with

- TanStack Start
- TypeScript
- React
- Tailwind CSS

## Deploy tandext on Vercel

Import the repository into Vercel. Use `bun run build` as the build command;
the Vercel CI flag selects Nitro’s `vercel` preset and generates `.vercel/output`
with SSR, assets, and the `/api/humanize` and `/api/detect` server endpoints.
Do not override the output directory to `dist` or add an SPA catch-all rewrite.

In Vercel → Project → Settings → Environment Variables, configure:

- `GEMINI_API_KEY`: required for humanization, from https://aistudio.google.com/apikey.
- `HF_TOKEN`: optional Hugging Face token with inference access, from https://huggingface.co/settings/tokens.

Enable the values for Production and Preview, then redeploy. Keys configured in
Lovable Cloud are not automatically copied into Vercel. Keep these server-only;
never prefix them with `VITE_` or commit their values.

The `src/routes/api/*.ts` TanStack Start server routes are the sole endpoint
entrypoints in development and Nitro’s Vercel deployment output; do not add
duplicate root `api/*.ts` functions. Both accept POST JSON: `{ text, tone }` for humanizing
and `{ text }` for detecting. Humanization returns `{ text }`; detection returns
AI/human percentages, sentence feedback, and the estimate source.

No visitor keys or account are required. Detection falls back when credentials
are absent or the provider fails. Its local score uses sentence-length burstiness
and lexical variety, not model-based perplexity; it is not proof of authorship.
Missing Gemini credentials produce a temporary-unavailability message, not a
fake rewrite. Writing is never persisted and responses are not cached.
Request parsing, provider failures, and route execution errors return JSON
responses, including errors; visiting either endpoint with GET returns JSON 405.

Before opening to heavy public traffic, configure Vercel Firewall rate limiting
for POST requests to these endpoints and provider quota limits. Origin checks
and input bounds are included but do not replace distributed abuse protection.
