import * as Y from 'yjs'
import { sha256 } from './chunks'
import type { GameArticle } from './types'

// Articles shipped with the app: public/articles.json lists them, each one points at a file in
// /public (.pdf, .md or .txt). Trusted like the app's own code, so not signed. authorId is ''.
type Entry = Omit<GameArticle, 'authorId' | 'createdAt'> & { file: string }

const base = import.meta.env.BASE_URL
const entries: Entry[] = await fetch(`${base}articles.json`, { cache: 'no-cache' })
  .then((r) => (r.ok ? r.json() : []))
  .catch((e: unknown) => {
    console.warn('No public/articles.json:', e)
    return []
  })

export const publicArticles: GameArticle[] = entries.map(({ file: _file, ...a }) => ({ ...a, missions: a.missions ?? [], authorId: '', createdAt: 0 }))

const SEED_WAIT_MS = 5_000 // after loading the saved copy, give online peers time to send theirs

async function readText(file: string) {
  const res = await fetch(`${base}${file}`, { cache: 'no-cache' })
  if (!res.ok) throw new Error(`${file}: ${res.status}`)
  if (!file.toLowerCase().endsWith('.pdf')) return res.text()

  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  const pdf = await pdfjs.getDocument({ data: await res.arrayBuffer() }).promise
  const pages: string[] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const { items } = await (await pdf.getPage(i)).getTextContent()
    pages.push(items.map((it) => ('str' in it ? it.str + (it.hasEOL ? '\n' : '') : '')).join(''))
  }
  return pages.join('\n\n').trim()
}

// The starting text as a Yjs update that every browser builds byte for byte the same way
// (client id taken from the text's hash). Two lonely browsers that both seed the article
// therefore insert the very same characters, and Yjs merges them into one copy, not two.
export async function seedUpdate(articleId: string, content: string) {
  const tmp = new Y.Doc()
  tmp.clientID = parseInt((await sha256(new TextEncoder().encode(content))).slice(0, 8), 16)
  tmp.getText(`gameText:${articleId}`).insert(0, content)
  return Y.encodeStateAsUpdate(tmp)
}

// When no peer had a version of a public article (its shared text is still empty), take it from
// /public. Applied as a local change, so it is sent to every peer; later edits travel the usual way.
// ponytail: two browsers seeding DIFFERENT file versions while apart would get both texts; fine
// while /public only changes with a deploy.
export async function seedPublicArticles(doc: Y.Doc, ready: Promise<unknown>) {
  if (!entries.length) return
  await ready
  await new Promise((r) => setTimeout(r, SEED_WAIT_MS))
  for (const a of entries) {
    if (doc.isDestroyed || doc.getText(`gameText:${a.id}`).length) continue
    try {
      Y.applyUpdate(doc, await seedUpdate(a.id, await readText(a.file)), 'public-seed')
    } catch (e) {
      console.error(`Could not load public article ${a.file}:`, e)
    }
  }
}
