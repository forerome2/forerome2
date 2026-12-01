// Builds the animated profile cards (dark + light SVGs) and README.md.
//
//   node profile/build.mjs
//
// Pulls public data for CONFIG.user from the GitHub API, caches it in
// profile/data.json, and falls back to that cache when the API is unreachable.
// Edit CONFIG below, rebuild, commit. The workflow does this daily.

import { readFileSync, writeFileSync, readdirSync, unlinkSync, existsSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// ─── things you edit ────────────────────────────────────────────────────────
const CONFIG = {
  user: 'iamanno247',
  display: 'Anno247', // trailing digits roll like an odometer
  branch: 'main',
  tagline: 'Building, breaking and learning in public.',
  about:
    'I write code, ship small projects and pick things up as I go. ' +
    'Open to collaboration, feedback and good ideas.',
  // Each link becomes its own clickable row. Add yours, for example:
  //   { label: 'email', href: 'mailto:you@example.com' },
  //   { label: 'linkedin', href: 'https://linkedin.com/in/your-name' },
  links: [{ label: 'repositories', href: 'https://github.com/iamanno247?tab=repositories' }],
  pin: [], // repo names to always feature first, e.g. ['my-best-repo']
  maxWork: 4, // how many repos appear under "selected work"
  skipRepos: [], // repos to never feature (the profile repo is skipped automatically)
}
// ────────────────────────────────────────────────────────────────────────────

const USER = CONFIG.user
const ROOT = process.env.ROOT_DIR || join(dirname(fileURLToPath(import.meta.url)), '..')
const PDIR = join(ROOT, 'profile')
const RAW = `https://raw.githubusercontent.com/${USER}/${USER}/${CONFIG.branch}/profile/`
const W = 880
const PAD = 32
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'DejaVu Sans Mono',monospace"

const THEMES = {
  light: { fg: '#14161f', line: 'rgba(20,22,31,.16)', sig: '#3a46d8' },
  dark: { fg: '#e6e8ef', line: 'rgba(230,232,239,.16)', sig: '#8f9dff' },
}

// ─── helpers ────────────────────────────────────────────────────────────────
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const r = (n, d = 2) => +n.toFixed(d)
const monoW = (n, size = 11) => n * size * 0.62
const clean = (s) => String(s || '').replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim()
const short = (n) => (n >= 1000 ? `${r(n / 1000, 1)}k` : String(n))
const day = (d) => d.toISOString().slice(0, 10)

function wrap(text, size, width, maxLines = Infinity) {
  const max = Math.max(12, Math.floor(width / (size * 0.62)))
  const lines = ['']
  for (const word of text.split(' ')) {
    const cur = lines[lines.length - 1]
    const next = (cur + ' ' + word).trim()
    if (next.length > max && cur) lines.push(word)
    else lines[lines.length - 1] = next
  }
  if (lines.length > maxLines) {
    lines.length = maxLines
    let last = lines[maxLines - 1]
    if (last.length > max - 1) last = last.slice(0, max - 1)
    lines[maxLines - 1] = last.replace(/[ ,.;:]+$/, '') + '…'
  }
  return lines
}

const arrow = (x, y, s = 8) =>
  `<path class="ar" d="M${x},${y + s}L${x + s},${y}M${x + s * 0.3},${y}H${x + s}V${y + s * 0.7}"/>`

function svg(theme, h, css, body, label) {
  const t = THEMES[theme]
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${h}" width="${W}" height="${h}" role="img" aria-label="${esc(label)}">
<title>${esc(label)}</title>
<style>
.m{font-family:${MONO};font-size:11px;fill:${t.fg}}
.b{font-family:${MONO};font-weight:800;fill:${t.fg}}
.dim{fill-opacity:.5}.mid{fill-opacity:.72}.sig{fill:${t.sig}}
.hair{stroke:${t.line};stroke-width:1}
.ar{fill:none;stroke:${t.sig};stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
${css}
@media(prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
${body}
</svg>
`
}

const header = (title, right = '') =>
  `<text class="m" x="${PAD}" y="30">${esc(title)}</text>` +
  (right ? `<text class="m dim" x="${W - PAD}" y="30" text-anchor="end">${esc(right)}</text>` : '') +
  `<line class="hair" x1="${PAD}" x2="${W - PAD}" y1="44.5" y2="44.5"/>`

// ─── data ───────────────────────────────────────────────────────────────────
const EMPTY = { asOf: day(new Date()), empty: true, user: null, totals: null, languages: {}, work: [], activity: {}, lastPush: null }

async function fetchData() {
  const headers = { 'User-Agent': 'profile-builder', Accept: 'application/vnd.github+json' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const get = async (url) => {
    const res = await fetch(url, { headers })
    if (!res.ok) throw new Error(`${url}: ${res.status}`)
    return res.json()
  }

  const user = await get(`https://api.github.com/users/${USER}`)
  const repos = []
  for (let page = 1; page <= 5; page++) {
    const batch = await get(`https://api.github.com/users/${USER}/repos?type=owner&sort=updated&per_page=100&page=${page}`)
    repos.push(...batch)
    if (batch.length < 100) break
  }

  const activity = {}
  try {
    const counted = new Set(['PushEvent', 'PullRequestEvent', 'IssuesEvent', 'IssueCommentEvent', 'PullRequestReviewEvent', 'CreateEvent', 'ReleaseEvent'])
    for (let page = 1; page <= 3; page++) {
      const events = await get(`https://api.github.com/users/${USER}/events/public?per_page=100&page=${page}`)
      for (const ev of events) {
        if (!counted.has(ev.type)) continue
        const w = ev.type === 'PushEvent' ? Math.min(Math.max(ev.payload?.size || 1, 1), 5) : 1
        const k = ev.created_at.slice(0, 10)
        activity[k] = (activity[k] || 0) + w
      }
      if (events.length < 100) break
    }
  } catch {
    // activity is optional
  }

  const own = repos.filter((x) => !x.fork)
  const featured = own.filter((x) => !x.archived && x.name.toLowerCase() !== USER.toLowerCase() && !CONFIG.skipRepos.includes(x.name))
  const rank = (a, b) => b.stargazers_count - a.stargazers_count || new Date(b.pushed_at) - new Date(a.pushed_at)
  const pinned = CONFIG.pin.map((n) => featured.find((x) => x.name === n)).filter(Boolean)
  const rest = featured.filter((x) => !pinned.includes(x)).sort(rank)
  const work = [...pinned, ...rest].slice(0, CONFIG.maxWork).map((x) => ({
    name: x.name,
    description: clean(x.description),
    language: x.language || '',
    stars: x.stargazers_count,
    url: x.html_url,
  }))

  const languages = {}
  for (const x of own) if (x.language) languages[x.language] = (languages[x.language] || 0) + 1

  const pushes = own.map((x) => x.pushed_at).filter(Boolean).sort()
  return {
    asOf: day(new Date()),
    empty: false,
    user: { followers: user.followers, repos: user.public_repos, since: (user.created_at || '').slice(0, 4) },
    totals: { stars: own.reduce((n, x) => n + x.stargazers_count, 0), forks: own.reduce((n, x) => n + x.forks_count, 0), repos: own.length },
    languages,
    work,
    activity,
    lastPush: pushes.length ? pushes[pushes.length - 1].slice(0, 10) : null,
  }
}

async function loadData() {
  if (process.env.DATA_FILE) return JSON.parse(readFileSync(process.env.DATA_FILE, 'utf8'))
  const cache = join(PDIR, 'data.json')
  try {
    if (process.env.OFFLINE) throw new Error('offline')
    const data = await fetchData()
    writeFileSync(cache, JSON.stringify(data, null, 2) + '\n')
    return data
  } catch (err) {
    console.warn(`using cached data (${err.message})`)
    if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'))
    return EMPTY
  }
}

// ─── cards ──────────────────────────────────────────────────────────────────
function hero(theme, d) {
  const name = CONFIG.display
  const m = name.match(/^(.*?)(\d+)$/)
  const letters = m ? m[1] : name
  const n = name.length
  const CW = Math.min(74, Math.floor(480 / n))
  const SIZE = Math.round((CW / 0.6) * 0.98)
  const BY = 180
  const LH = Math.round(SIZE * 1.15)
  const label = `${name}. ${CONFIG.tagline}`

  let css = ''
  let body =
    `<text class="m" x="${PAD}" y="30">${esc(USER)} <tspan class="sig">@</tspan> github</text>` +
    `<line class="hair" x1="${PAD}" x2="${W - PAD}" y1="44.5" y2="44.5"/>`

  ;[...name].forEach((ch, i) => {
    const cx = r(PAD + CW * (i + 0.5))
    if (i < letters.length) {
      body += `<text class="b" x="${cx}" y="${BY}" text-anchor="middle" font-size="${SIZE}">${esc(ch)}</text>`
      return
    }
    // trailing digits: a strip of 0-9-0, clipped to one glyph, rolled like an odometer
    const t = +ch
    const col = i - letters.length
    const id = `c${col}`
    let strip = ''
    for (let k = 0; k <= 10; k++) {
      strip += `<text class="b sig" x="${cx}" y="${BY + k * LH}" text-anchor="middle" font-size="${SIZE}">${k % 10}</text>`
    }
    body +=
      `<clipPath id="${id}"><rect x="${r(cx - CW / 2)}" y="${r(BY - SIZE * 0.8)}" width="${CW}" height="${r(SIZE * 0.95)}"/></clipPath>` +
      `<g clip-path="url(#${id})"><g class="roll roll${col}" style="transform:translateY(${-t * LH}px)">${strip}</g></g>`
    css +=
      `@keyframes roll${col}{` +
      `0%,52%{transform:translateY(${-t * LH}px);animation-timing-function:cubic-bezier(.55,0,.25,1)}` +
      `64%{transform:translateY(${-10 * LH}px)}` +
      `64.01%{transform:translateY(0px);animation-timing-function:cubic-bezier(.3,0,.2,1)}` +
      `78%,100%{transform:translateY(${-t * LH}px)}}` +
      `.roll${col}{animation:roll${col} 11s linear infinite;animation-delay:${r(-col * 0.45)}s}`
  })

  if (d.user) {
    const rows = [
      ['followers', short(d.user.followers)],
      ['public repos', short(d.user.repos)],
      ['stars', short(d.totals.stars)],
      ...(d.user.since ? [['on github since', d.user.since]] : []),
    ]
    rows.forEach(([k, v], i) => {
      const y = 108 + i * 24
      body += `<text class="m dim" x="640" y="${y}">${esc(k)}</text><text class="m" x="${W - PAD}" y="${y}" text-anchor="end">${esc(v)}</text>`
    })
  }

  body += `<text class="m mid" x="${PAD}" y="214" font-size="14">${esc(CONFIG.tagline)}</text>`
  body += `<line class="hair" x1="${PAD}" x2="${W - PAD}" y1="240.5" y2="240.5"/>`
  return { h: 252, css, body, label }
}

function about(theme) {
  const lines = wrap(CONFIG.about, 14, W - PAD * 2)
  let body = header('about')
  lines.forEach((l, i) => (body += `<text class="m" x="${PAD}" y="${80 + i * 22}" font-size="14">${esc(l)}</text>`))
  const h = 80 + lines.length * 22 + 14
  return { h, css: '', body, label: CONFIG.about }
}

function languages(theme, d) {
  const entries = Object.entries(d.languages).sort((a, b) => b[1] - a[1])
  const total = entries.reduce((n, [, c]) => n + c, 0)
  let body = header('languages', total ? `across ${total} public ${total === 1 ? 'repo' : 'repos'}` : '')
  if (!total) {
    body += `<text class="m dim" x="${PAD}" y="80" font-size="13">Languages appear here after the first refresh.</text>`
    return { h: 108, css: '', body, label: 'Languages appear after the first refresh.' }
  }

  const top = entries.slice(0, 6)
  const other = entries.slice(6).reduce((n, [, c]) => n + c, 0)
  if (other) top.push(['other', other])
  const shades = [1, 0.7, 0.52, 0.4, 0.3, 0.22, 0.16]
  const gap = 3
  const avail = W - PAD * 2 - gap * (top.length - 1)
  let x = PAD
  top.forEach(([, c], i) => {
    const w = r((c / total) * avail)
    body +=
      i === 0
        ? `<rect class="sigf" x="${r(x)}" y="68" width="${w}" height="12" rx="2"/>`
        : `<rect class="fgf" x="${r(x)}" y="68" width="${w}" height="12" rx="2" fill-opacity="${shades[i]}"/>`
    x += w + gap
  })

  let lx = PAD
  let ly = 112
  top.forEach(([lang, c], i) => {
    const text = `${lang} ${Math.round((c / total) * 100)}%`
    const w = monoW(text.length, 12) + 30
    if (lx + w > W - PAD && lx > PAD) {
      lx = PAD
      ly += 24
    }
    body +=
      `<rect class="${i === 0 ? 'sigf' : 'fgf'}" x="${r(lx)}" y="${ly - 9}" width="9" height="9" rx="1.5"${i === 0 ? '' : ` fill-opacity="${shades[i]}"`}/>` +
      `<text class="m" x="${r(lx + 17)}" y="${ly}" font-size="12">${esc(text)}</text>`
    lx += w
  })

  const css = `.sigf{fill:${THEMES[theme].sig}}.fgf{fill:${THEMES[theme].fg}}`
  const label = 'Languages: ' + top.map(([l, c]) => `${l} ${Math.round((c / total) * 100)}%`).join(', ')
  return { h: ly + 30, css, body, label }
}

const head = (title, right) => (theme) => ({ h: 52, css: '', body: header(title, right), label: title })

function workRow(theme, p, i, count) {
  const desc = p.description ? wrap(p.description, 12, W - PAD * 2 - 60, 2) : []
  const name = p.name.length > 44 ? p.name.slice(0, 43) + '…' : p.name
  const h = desc.length ? 58 + (desc.length - 1) * 17 + 26 : 54
  const meta = [p.language, p.stars ? `★ ${short(p.stars)}` : ''].filter(Boolean).join('   ')

  let body = `<text class="b" x="${PAD}" y="34" font-size="20">${esc(name)}</text>`
  if (meta) body += `<text class="m dim" x="${W - PAD - 30}" y="34" font-size="12" text-anchor="end">${esc(meta)}</text>`
  body += `<g class="nudge" style="animation-delay:${r(-i * 0.7)}s">${arrow(W - PAD - 16, 20)}</g>`
  desc.forEach((l, k) => (body += `<text class="m mid" x="${PAD}" y="${58 + k * 17}" font-size="12">${esc(l)}</text>`))
  body += `<line class="hair" x1="${PAD}" x2="${W - PAD}" y1="${h - 0.5}" y2="${h - 0.5}"/>`
  const css = '@keyframes nudge{0%,70%,100%{transform:none}80%{transform:translate(3px,-3px)}}.nudge{animation:nudge 3.4s ease-in-out infinite}'
  return { h, css, body, label: `${p.name}${p.description ? ': ' + p.description : ''}` }
}

function workEmpty() {
  return () => ({
    h: 84,
    css: '',
    body:
      `<text class="b" x="${PAD}" y="34" font-size="20">Nothing here yet</text>` +
      `<text class="m mid" x="${PAD}" y="58" font-size="12">Your repositories show up here after the first refresh.</text>` +
      `<line class="hair" x1="${PAD}" x2="${W - PAD}" y1="83.5" y2="83.5"/>`,
    label: 'Repositories appear after the first refresh.',
  })
}

function activity(theme, d) {
  const WEEKS = 13
  const P = 26
  const C = 22
  const gx = PAD
  const gy = 70
  const asOf = new Date(d.asOf + 'T00:00:00Z')
  const start = new Date(asOf)
  start.setUTCDate(start.getUTCDate() - ((WEEKS - 1) * 7 + asOf.getUTCDay()))

  const t = THEMES[theme]
  let body = header('activity', 'public events, last 13 weeks')
  let total = 0
  let overlays = ''
  const lvl = (n) => (n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : 4)

  for (let c = 0; c < WEEKS; c++) {
    for (let rw = 0; rw < 7; rw++) {
      const dt = new Date(start)
      dt.setUTCDate(start.getUTCDate() + c * 7 + rw)
      if (dt > asOf) continue
      const n = d.activity[day(dt)] || 0
      total += n
      const x = gx + c * P
      const y = gy + rw * P
      const l = lvl(n)
      const fill = l === 4 ? `class="sigf"` : `class="fgf" fill-opacity="${[0.08, 0.28, 0.5, 0.78][l]}"`
      body += `<rect ${fill} x="${x}" y="${y}" width="${C}" height="${C}" rx="3"/>`
      overlays += `<rect class="wv" style="animation-delay:${r(c * 0.16 + rw * 0.05)}s" x="${x}" y="${y}" width="${C}" height="${C}" rx="3"/>`
    }
  }
  body += overlays

  const ly = gy + 7 * P + 14
  body += `<text class="m dim" x="${gx}" y="${ly + 10}">less</text>`
  const lx0 = gx + monoW(4) + 10
  ;[0.08, 0.28, 0.5, 0.78].forEach((o, i) => (body += `<rect class="fgf" fill-opacity="${o}" x="${lx0 + i * 16}" y="${ly}" width="12" height="12" rx="2"/>`))
  body += `<rect class="sigf" x="${lx0 + 64}" y="${ly}" width="12" height="12" rx="2"/>`
  body += `<text class="m dim" x="${lx0 + 84}" y="${ly + 10}">more</text>`

  if (d.totals && d.user) {
    const stats = [
      ['stars', d.totals.stars],
      ['forks', d.totals.forks],
      ['followers', d.user.followers],
      ['public repos', d.user.repos],
    ]
    stats.forEach(([k, v], i) => {
      const x = 500 + (i % 2) * 190
      const y = 124 + Math.floor(i / 2) * 100
      body += `<text class="b" x="${x}" y="${y}" font-size="52">${esc(short(v))}</text><text class="m dim" x="${x}" y="${y + 22}" font-size="12">${esc(k)}</text>`
    })
  } else {
    body += `<text class="m dim" x="500" y="124" font-size="13">Numbers appear after the first refresh.</text>`
  }

  const css =
    `.sigf{fill:${t.sig}}.fgf{fill:${t.fg}}` +
    `@keyframes wave{0%{opacity:0}4%{opacity:.55}11%,100%{opacity:0}}` +
    `.wv{fill:${t.sig};opacity:0;animation:wave 9s linear infinite}`
  const h = ly + 46
  const bits = d.totals && d.user ? `${d.totals.stars} stars, ${d.totals.forks} forks, ${d.user.followers} followers.` : ''
  return { h, css, body, label: `${total} public events in the last 13 weeks. ${bits}`.trim() }
}

function linkRow(l) {
  return (theme) => {
    const text = l.href.replace(/^https?:\/\//, '').replace(/^mailto:/, '')
    const t = text.length > 52 ? text.slice(0, 51) + '…' : text
    const body =
      `<text class="b" x="${PAD}" y="34" font-size="20">${esc(l.label)}</text>` +
      `<text class="m dim" x="${W - PAD - 30}" y="34" font-size="12" text-anchor="end">${esc(t)}</text>` +
      `<g class="nudge">${arrow(W - PAD - 16, 20)}</g>` +
      `<line class="hair" x1="${PAD}" x2="${W - PAD}" y1="51.5" y2="51.5"/>`
    const css = '@keyframes nudge{0%,70%,100%{transform:none}80%{transform:translate(3px,-3px)}}.nudge{animation:nudge 3.4s ease-in-out infinite}'
    return { h: 52, css, body, label: l.label }
  }
}

function colophon(theme, d) {
  const left = 'built by profile/build.mjs, refreshed daily'
  const right = d.lastPush ? `last push ${d.lastPush}` : ''
  const body =
    `<text class="m dim" x="${PAD}" y="26">${esc(left)}</text>` +
    (right ? `<text class="m dim" x="${W - PAD}" y="26" text-anchor="end">${esc(right)}</text>` : '')
  return { h: 44, css: '', body, label: left }
}

// ─── assemble ───────────────────────────────────────────────────────────────
async function main() {
  mkdirSync(PDIR, { recursive: true })
  const d = await loadData()

  const sections = [
    { name: 'hero', href: `https://github.com/${USER}`, build: (t) => hero(t, d) },
    { name: 'about', href: `https://github.com/${USER}`, build: about },
    { name: 'languages', href: `https://github.com/${USER}?tab=repositories`, build: (t) => languages(t, d) },
    { name: 'work', href: `https://github.com/${USER}?tab=repositories`, build: head('selected work', 'starred first, then most recent') },
  ]
  if (d.work.length) {
    d.work.forEach((p, i) => sections.push({ name: `work-${i + 1}`, href: p.url, build: (t) => workRow(t, p, i, d.work.length), compact: true }))
  } else {
    sections.push({ name: 'work-1', href: `https://github.com/${USER}?tab=repositories`, build: workEmpty(), compact: true })
  }
  sections.push({ name: 'activity', href: `https://github.com/${USER}`, build: (t) => activity(t, d) })
  if (CONFIG.links.length) {
    sections.push({ name: 'links', href: CONFIG.links[0].href, build: head('links') })
    CONFIG.links.forEach((l, i) => sections.push({ name: `link-${i + 1}`, href: l.href, build: linkRow(l), compact: true }))
  }
  sections.push({ name: 'colophon', href: `https://github.com/${USER}/${USER}`, build: (t) => colophon(t, d) })

  const files = {}
  const alts = {}
  for (const sec of sections) {
    for (const theme of ['dark', 'light']) {
      const { h, css, body, label } = sec.build(theme)
      const text = svg(theme, h, css, body, label)
      const hash = createHash('sha1').update(text).digest('hex').slice(0, 12)
      const file = `${sec.name}-${theme}-${hash}.svg`
      writeFileSync(join(PDIR, file), text)
      files[`${sec.name}-${theme}`] = file
      alts[sec.name] = label
    }
  }

  const keep = new Set(Object.values(files))
  for (const f of readdirSync(PDIR)) {
    if (/^[a-z0-9-]+-(dark|light)-[0-9a-f]{12}\.svg$/.test(f) && !keep.has(f)) unlinkSync(join(PDIR, f))
  }

  const pic = (sec) =>
    `<a href="${esc(sec.href)}"><picture>` +
    `<source media="(prefers-color-scheme: dark)" srcset="${RAW}${files[`${sec.name}-dark`]}">` +
    `<img src="${RAW}${files[`${sec.name}-light`]}" width="100%" alt="${esc(alts[sec.name])}">` +
    `</picture></a>`

  // compact rows sit directly under each other; other cards get a blank line between them
  let out = '<!-- Generated by profile/build.mjs. Edit CONFIG there, then rebuild. -->\n'
  sections.forEach((sec, i) => {
    const prev = sections[i - 1]
    out += prev && sec.compact && (prev.compact || prev.name === 'work' || prev.name === 'links') ? '\n' : '\n\n'
    out += pic(sec)
  })
  writeFileSync(join(ROOT, 'README.md'), out.replace(/^\n+/, '\n') + '\n')
  console.log(`wrote ${Object.keys(files).length} cards and README.md`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
