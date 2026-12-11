/**
 * Each study or movement as its own MEI <mdiv>, so Verovio knows where it ends: it doesn't stretch the last line of an
 * mdiv to the margin (unless the music nearly fills it, `minLastJustification`), but has no such rule for a section's
 * last line. The mdivs still share pages (`mdivAll`).
 *
 * A section starts at each line break left in the file (section-breaks.ts). The new mdiv's score definition carries on
 * from the one before: the clef, key, meter and tempo in force, with the meter shown only where it changes and the
 * instrument's short name. Sections stay together where something, such as a tie or a slur, reaches across the break.
 */
const MEI_NS = 'http://www.music-encoding.org/ns/mei'
const XML_NS = 'http://www.w3.org/XML/1998/namespace'

const all = (el: Element, name: string) => Array.from(el.getElementsByTagNameNS(MEI_NS, name))

export function splitSections(doc: Document) {
  const mdivs = all(doc.documentElement, 'mdiv')
  const score = all(doc.documentElement, 'score')[0]
  const scoreDef = score && Array.from(score.children).find((c) => c.localName === 'scoreDef')
  if (mdivs.length !== 1 || !scoreDef) return

  const groups = joinReaching(groupsOf(score))
  if (groups.length < 2) return

  const state = scoreDef.cloneNode(true) as Element
  for (const child of Array.from(score.children)) if (child !== scoreDef) child.remove()
  let bpm = scoreDef.getAttribute('midi.bpm')
  let last = mdivs[0]
  groups.forEach((items, i) => {
    let into = score
    if (i > 0) {
      const firstMeasure = items.findIndex((el) => el.localName !== 'scoreDef')
      const changes = items.splice(0, Math.max(0, firstMeasure))
      for (const change of changes) carry(state, change)
      const own = state.cloneNode(true) as Element
      const newMeter = changes.some((c) => all(c, 'meterSig').length || all(c, 'meterSigGrp').length)
      if (!newMeter) for (const meter of all(own, 'meterSig')) meter.setAttribute('visible', 'false')
      for (const label of all(own, 'label')) {
        const short = Array.from(label.parentElement!.children).find((c) => c.localName === 'labelAbbr')
        label.textContent = short?.textContent ?? ''
      }
      for (const el of [own, ...Array.from(own.querySelectorAll('*'))]) el.removeAttributeNS(XML_NS, 'id')
      if (bpm) own.setAttribute('midi.bpm', bpm)
      const mdiv = doc.createElementNS(MEI_NS, 'mdiv')
      into = doc.createElementNS(MEI_NS, 'score')
      into.append(own)
      mdiv.append(into)
      last.after(mdiv)
      last = mdiv
    }
    const section = doc.createElementNS(MEI_NS, 'section')
    section.append(...items)
    into.append(section)
    // what's in force when this section ends
    for (const el of section.querySelectorAll('scoreDef, layer clef[shape], tempo')) {
      if (el.localName === 'scoreDef') carry(state, el)
      else if (el.localName === 'tempo') bpm = el.getAttribute('midi.bpm') ?? bpm
      else {
        const n = el.closest('staff')?.getAttribute('n')
        for (const def of all(state, 'staffDef')) if (def.getAttribute('n') === n) replaceChild(def, el)
      }
    }
  })
}

/** The score's measures, endings and definitions in order, in groups that start at each line break. */
function groupsOf(score: Element): Element[][] {
  const groups: Element[][] = [[]]
  const walk = (el: Element) => {
    for (const child of Array.from(el.children)) {
      if (child.localName === 'section') walk(child)
      else if (child.localName === 'sb' || child.localName === 'pb') {
        // (one before any music, at the very start, divides nothing)
        if (groups[groups.length - 1].some(isMusic)) groups.push([])
      } else if (child.localName !== 'expansion') groups[groups.length - 1].push(child)
    }
  }
  for (const child of Array.from(score.children)) if (child.localName === 'section') walk(child)
  return groups.filter((g) => g.some(isMusic))
}

const isMusic = (el: Element) => el.localName === 'measure' || el.localName === 'ending'

/** The groups, with those that something reaches across (by id, or by counting bars on) put together. */
function joinReaching(groups: Element[][]): Element[][] {
  const groupOf = new Map<string, number>()
  const measureGroups: number[] = []
  const reaches: { from: number; id?: string; measure?: number }[] = []
  groups.forEach((items, g) => {
    for (const item of items) {
      const inside = [item, ...Array.from(item.querySelectorAll('*'))]
      for (const el of inside) {
        const id = el.getAttributeNS(XML_NS, 'id')
        if (id) groupOf.set(id, g)
        if (el.localName === 'measure') measureGroups.push(g)
        for (const ref of ['startid', 'endid']) {
          const to = el.getAttribute(ref)
          if (to) reaches.push({ from: g, id: to.replace(/^#/, '') })
        }
        const bars = parseInt(el.getAttribute('tstamp2') ?? '', 10)
        if (/^\d+m/.test(el.getAttribute('tstamp2') ?? '')) reaches.push({ from: g, measure: measureGroups.length - 1 + bars })
      }
    }
  })
  const joined = new Set<number>() // groups that go with the one before
  for (const { from, id, measure } of reaches) {
    const to = id !== undefined ? groupOf.get(id) : measureGroups[measure!]
    if (to === undefined) continue
    for (let g = Math.min(from, to) + 1; g <= Math.max(from, to); g++) joined.add(g)
  }
  if (!joined.size) return groups
  const out: Element[][] = []
  groups.forEach((items, g) => {
    if (!joined.has(g)) return out.push(items)
    // still starts a new line, as it did
    out[out.length - 1].push(items[0].ownerDocument.createElementNS(MEI_NS, 'sb'), ...items)
  })
  return out
}

/** Bring a score definition up to date with a later change to it. */
function carry(state: Element, change: Element) {
  const defs = all(state, 'staffDef')
  for (const child of Array.from(change.children)) {
    if (/^(clef|keySig|meterSig|meterSigGrp)$/.test(child.localName)) for (const def of defs) replaceChild(def, child)
  }
  for (const part of all(change, 'staffDef')) {
    const def = defs.find((d) => d.getAttribute('n') === part.getAttribute('n'))
    if (!def) continue
    for (const a of Array.from(part.attributes)) if (a.name !== 'xml:id') def.setAttributeNS(a.namespaceURI, a.name, a.value)
    for (const child of Array.from(part.children)) replaceChild(def, child)
  }
}

function replaceChild(parent: Element, child: Element) {
  const meter = /^meterSig/.test(child.localName)
  for (const old of Array.from(parent.children)) {
    if (old.localName === child.localName || (meter && /^meterSig/.test(old.localName))) old.remove()
  }
  parent.append(child.cloneNode(true))
}
