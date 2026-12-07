// Turn a finished run's output into something the panel can draw. Every provider answers in its
// own shape: this finds the list of things in the answer, reads the fields most lists share and
// says what kind of list it is. Nothing here is trusted: every value is cut to length and passed on
// as plain text, and only https links are kept. Ported from hermes-monid-plugin results.py.

import type { MediaLink, ResultItem, ResultView } from "../../shared/contracts";

const MAX_ITEMS = 40;
const MAX_TEXT = 320;
const MAX_COLUMNS = 6;
const MAX_MEDIA = 24;

const LIST_KEYS = ["results", "items", "data", "places", "local_results", "shopping_results", "organic_results",
  "posts", "tweets", "products", "videos", "images", "articles", "news", "reviews", "records"];
const TITLE = ["name", "title", "headline", "fullName", "full_name", "displayName", "question"];
const SUBTITLE = ["address", "formatted_address", "source", "location", "company", "domain", "subtitle", "channel"];
const TEXT = ["text", "full_text", "content", "body", "description", "snippet", "caption", "summary"];
const AUTHOR = ["author", "username", "userName", "screen_name", "handle", "user", "owner", "channelName"];
const RATING = ["rating", "stars", "score", "averageRating"];
const REVIEWS = ["reviewCount", "reviews", "reviews_count", "user_ratings_total", "ratingCount", "reviewsCount"];
const PRICE = ["price", "extracted_price", "priceText", "amount", "salePrice"];
const IMAGE = ["thumbnail", "image", "imageUrl", "image_url", "photo", "picture", "thumbnailUrl", "cover", "avatar"];
const URL_KEYS = ["url", "link", "product_link", "website", "permalink", "href"];
const LIKES = ["likes", "likeCount", "favorite_count", "likesCount", "upvotes"];
const SHARES = ["retweets", "retweetCount", "shares", "shareCount", "reposts"];
const VIEWS = ["views", "viewCount", "impressions", "playCount"];
const DATE = ["date", "createdAt", "created_at", "publishedAt", "timestamp", "time"];
const MEDIA = /^https:\/\/\S+\.(png|jpe?g|webp|gif|mp4|webm|mov)(\?\S*)?$/i;
const VIDEO = /\.(mp4|webm|mov)(\?|$)/i;
const MEDIA_KEY = /(image|img|photo|picture|thumbnail|video|clip|render|preview)/i;
const VIDEO_KEY = /(video|clip)/i;
const NOT_MEDIA = /\.(glb|gltf|fbx|obj|usdz|stl|zip|json|pdf|mp3|wav)(\?|$)/i;
const LINK_KEY = /(^|_)(url|uri|src|link|href)$/i;
// Control characters and the marks that reorder text on screen.
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u202A-\u202E\u2066-\u2069]/g;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function text(value: unknown, limit = MAX_TEXT): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(CONTROL, "").trim();
  if (!cleaned) return undefined;
  return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
}

function https(value: unknown): string | undefined {
  return typeof value === "string" && value.startsWith("https://") && value.length < 2000 && !/\s/.test(value) ? value : undefined;
}

function number(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const found = /^\s*(-?\d+(?:[.,]\d+)?)\s*$/.exec(value);
    if (found) return Number(found[1].replace(",", "."));
  }
  return undefined;
}

function pick<T>(item: Obj, keys: string[], convert: (v: unknown) => T | undefined): T | undefined {
  for (const key of keys) {
    if (!(key in item)) continue;
    const raw = item[key];
    let value = raw;
    if (isObj(raw)) {
      // {"user": {"name": ...}}, {"price": {"value": ...}}
      const inner = ["name", "value", "text", "url", "username", "userName"].find((k) => k in raw);
      value = inner ? raw[inner] : undefined;
    }
    const converted = convert(value);
    if (converted !== undefined) return converted;
  }
  return undefined;
}

function coordinates(item: Obj): [number, number] | null {
  const pairs = [["latitude", "longitude"], ["lat", "lng"], ["lat", "lon"], ["lat", "long"]];
  for (const holder of [item, item.gps_coordinates, item.location, item.coordinates, item.geo]) {
    if (!isObj(holder)) continue;
    for (const [latKey, lngKey] of pairs) {
      const lat = number(holder[latKey]);
      const lng = number(holder[lngKey]);
      if (lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)) return [lat, lng];
    }
  }
  return null;
}

/** The list of records in an answer: a well-known key first, else the longest list of objects. */
export function findList(output: unknown, depth = 0): Obj[] | null {
  if (Array.isArray(output)) return output.length && output.slice(0, 5).every(isObj) ? (output as Obj[]) : null;
  if (!isObj(output) || depth > 3) return null;
  for (const key of LIST_KEYS) {
    const found = key in output ? findList(output[key], depth + 1) : null;
    if (found) return found;
  }
  let best: Obj[] | null = null;
  for (const value of Object.values(output)) {
    const found = findList(value, depth + 1);
    if (found && (!best || found.length > best.length)) best = found;
  }
  return best;
}

/** Pictures and video in an answer: links that end in a media type, and links under a key that
 *  names one (a signed link often has no file ending). */
export function findMedia(output: unknown, found: MediaLink[] = [], depth = 0, key = ""): MediaLink[] {
  if (found.length >= MAX_MEDIA || depth > 10) return found;
  const fresh = (link: string) => found.every((m) => m.url !== link);
  if (typeof output === "string") {
    const link = https(output);
    const named = MEDIA_KEY.test(key) && !NOT_MEDIA.test(output);
    if (link && (MEDIA.test(link) || named) && fresh(link)) {
      found.push({ url: link, video: VIDEO.test(link) || (VIDEO_KEY.test(key) && !MEDIA.test(link)) });
    }
  } else if (isObj(output)) {
    // A file described beside its link: {"download_link": "https://…", "content_type": "image/png"}.
    const kind = String(output.content_type ?? output.mime_type ?? "").toLowerCase();
    if (kind.startsWith("image/") || kind.startsWith("video/")) {
      for (const value of Object.values(output)) {
        const link = https(value);
        if (link && found.length < MAX_MEDIA && fresh(link)) found.push({ url: link, video: kind.startsWith("video/") });
      }
      return found;
    }
    for (const [name, value] of Object.entries(output)) {
      // "url" inside {"image": {"url": ...}} is still a picture, and so is "download_link".
      const carries = MEDIA_KEY.test(name) || !LINK_KEY.test(name);
      findMedia(value, found, depth + 1, carries ? name : key);
    }
  } else if (Array.isArray(output)) {
    for (const value of output.slice(0, 60)) findMedia(value, found, depth + 1, key);
  }
  return found;
}

function normalize(item: Obj): ResultItem {
  const row: ResultItem = {
    title: pick(item, TITLE, (v) => text(v, 160)),
    subtitle: pick(item, SUBTITLE, (v) => text(v, 160)),
    text: pick(item, TEXT, (v) => text(v)),
    author: pick(item, AUTHOR, (v) => text(v, 80)),
    rating: pick(item, RATING, number),
    reviews: pick(item, REVIEWS, number),
    price: pick(item, PRICE, (v) => text(v, 40)),
    image: pick(item, IMAGE, https),
    url: pick(item, URL_KEYS, https),
    likes: pick(item, LIKES, number),
    shares: pick(item, SHARES, number),
    views: pick(item, VIEWS, number),
    date: pick(item, DATE, (v) => text(v, 40)),
    category: pick(item, ["category", "type", "kind"], (v) => text(v, 60)),
  };
  if (item.permanentlyClosed === true || item.permanently_closed === true) row.closed = true;
  const where = coordinates(item);
  if (where) [row.lat, row.lng] = where;
  if (row.rating !== undefined && (row.rating < 0 || row.rating > 10)) row.rating = undefined;
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined)) as ResultItem;
}

function table(records: Obj[]): { columns: string[]; rows: string[][] } {
  const counts = new Map<string, number>();
  for (const record of records) {
    for (const [key, value] of Object.entries(record)) if (text(value, 10) !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const order = new Map(Object.keys(records[0] ?? {}).map((key, index) => [key, index]));
  const columns = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_COLUMNS)
    .map(([key]) => key)
    .sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99));
  return {
    columns: columns.map((c) => text(c, 40) ?? ""),
    rows: records.map((record) => columns.map((c) => text(record[c], 120) ?? "")),
  };
}

/** An answer with no list in it, as name and value pairs. */
function facts(output: unknown, prefix = "", out: [string, string][] = [], depth = 0): [string, string][] {
  if (out.length >= 24 || depth > 3) return out;
  if (isObj(output)) {
    for (const [key, value] of Object.entries(output)) facts(value, prefix ? `${prefix}.${key}` : key, out, depth + 1);
  } else if (Array.isArray(output)) {
    output.slice(0, 6).forEach((value, index) => facts(value, `${prefix}[${index}]`, out, depth + 1));
  } else {
    const value = text(output, 200);
    if (value !== undefined && out.length < 24) out.push([text(prefix, 80) ?? "value", value]);
  }
  return out;
}

/** What to draw for a run's output. */
export function view(output: unknown): ResultView {
  const all = findList(output);
  const media = !all || all.length <= 8 ? findMedia(output) : [];
  if (!all) return media.length ? { kind: "media", media, total: media.length } : { kind: "facts", facts: facts(output), total: 0 };

  const records = all.slice(0, MAX_ITEMS).filter(isObj);
  const items = records.map(normalize);
  const share = (key: keyof ResultItem) => items.filter((i) => key in i).length / Math.max(1, items.length);

  let kind: "places" | "products" | "posts" | "cards" | "table";
  if (share("lat") >= 0.5 && share("title") >= 0.5) kind = "places";
  else if (share("image") >= 0.6 && share("price") >= 0.5) kind = "products";
  else if (media.length && share("title") < 0.5 && share("text") < 0.5) return { kind: "media", media, total: media.length };
  else if (share("text") >= 0.6 && (share("author") >= 0.4 || share("likes") >= 0.4)) kind = "posts";
  else if (share("title") >= 0.7 && (share("image") >= 0.6 || share("text") >= 0.6 || share("url") >= 0.6)) kind = "cards";
  else if (share("image") >= 0.7 && share("title") < 0.5 && share("text") < 0.5) {
    // A list of pictures with nothing to read beside them (a photo search): show the pictures.
    const pictures = items.flatMap((i) => (i.image ? [{ url: i.image, video: false }] : [])).slice(0, MAX_MEDIA);
    return { kind: "media", media: pictures, total: all.length };
  } else kind = "table";

  return { kind, items, total: all.length, truncated: all.length > items.length, ...table(records) };
}
