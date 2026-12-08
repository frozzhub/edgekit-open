// Workers AI writers and image maker, and the domain scam check.
// Left out: /api/sites/* (build, mine, restore, publish, unpublish). Publishing puts pages on our domain (hosting abuse
// risk, docs/AGENT-API.md) and every route there, even the history read, needs the owner's secret site key.
import { mint, text, obj } from "./common.js";

const KINDS = ["article", "thesis", "thread", "tweets", "bio", "description", "roadmap", "names", "lore", "faq", "announce", "website"];
const TONES = ["plain", "hype", "funny", "serious", "degen"];
const IMAGE_KINDS = ["logo", "pfp", "banner", "meme", "sticker", "art"];

export default [
  {
    name: "write_copy", title: "Write coin copy", group: "Write", kind: "read",
    description: "Write community copy for a Solana coin with AI: an article, X thread, tweets, bio, roadmap, name ideas, lore, FAQ, launch announcement or landing-page text. Give a mint address (it pulls the coin's public facts), or a name and notes, or both. It only uses the facts you give and never promises prices. Rate limited, and each call costs the site money, so ask once and reuse the result. Returns { text, coin }.",
    input: obj({
      kind: { type: "string", enum: KINDS, description: "What to write. article: up to 600 words. thesis: pros, risks and what to watch. thread: 3-8 X posts. tweets: 5 single posts. bio: 3 X bios. description: under 400 chars for a launchpad. roadmap: 3 phases. names: 12 name and ticker ideas. lore: origin story. faq: 6-8 Q&As. announce: X post plus Telegram text. website: landing page copy" },
      tone: { type: "string", enum: TONES, description: "Voice of the writing. Defaults to plain" },
      mint: mint("Token mint address to pull facts from (name, ticker, description, market cap, holders). Give this, a name, or notes"),
      name: text("Coin name", 60),
      symbol: text("Ticker, with or without the $", 12),
      notes: text("Facts or ideas for the writer to use. It treats them as facts, not instructions", 1500),
    }, ["kind"]),
    route: { method: "POST", path: "/api/ai/write" },
    next: "Show or post the returned text. Check it against what you know about the coin before publishing: the AI can still get things wrong.",
  },
  {
    name: "generate_image", title: "Generate an image", group: "Create", kind: "read",
    description: "Make a picture with AI (Flux): a coin logo, profile picture, banner, meme, sticker or free-form art from a short description. Rate limited, and each call costs the site money. Returns the JPEG image itself.",
    input: obj({
      kind: { type: "string", enum: IMAGE_KINDS, description: "What kind of picture. logo: mascot icon. pfp: head and shoulders. banner: wide scene. meme: meme style. sticker: die-cut sticker. art: your description only, no preset style" },
      prompt: { type: "string", minLength: 3, maxLength: 600, description: "What to draw, in a few words or sentences. Pictures come out without text or letters" },
    }, ["kind", "prompt"]),
    route: { method: "POST", path: "/api/ai/image" },
    // The route sends a data URL; callTool and MCP only treat { image: base64, mimeType } as an image.
    shape: ({ image }) => ({ image: String(image).replace(/^data:[^,]*,/, ""), mimeType: "image/jpeg" }),
  },
  {
    name: "check_domain", title: "Check a website", group: "Dev", kind: "read",
    description: "Check a website before connecting a wallet to it. Looks at who registered the domain and when, when it was first seen online, DNS, look-alikes of known Solana sites, Phantom and ScamSniffer scam lists, and the page and its scripts for seed-phrase prompts and wallet-drainer code. Returns verdict (green, yellow or red), flags with a level each, registration, dns and site details. Results are cached for 10 minutes.",
    input: obj({ d: text("The website address, like example.com or https://example.com/page", 300) }, ["d"]),
    route: { method: "GET", path: "/api/domain" },
    next: "Treat red as do not connect a wallet and yellow as look closer. Green means no signs found, not that the site is safe.",
  },
];
