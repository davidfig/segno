/**
 * Just enough of a DOM for `src/layout/scene.ts` to read Verovio's SVG in Node, which has no DOMParser: elements,
 * text, attributes, and the few selectors it uses (`tag`, `.class`, `[attr]`, `*`, and `a > b`). Not a general parser.
 */
class Node_ {
  nodeType = 1
  childNodes: (Node_ | { nodeType: 3; textContent: string })[] = []
  parentElement: Node_ | null = null
  attrs = new Map<string, string>()
  constructor(public tagName: string) {}
  get localName() {
    return this.tagName.replace(/^.*:/, '')
  }
  get children() {
    return this.childNodes.filter((n): n is Node_ => n instanceof Node_)
  }
  getAttribute(name: string) {
    return this.attrs.get(name) ?? null
  }
  hasAttribute(name: string) {
    return this.attrs.has(name)
  }
  matches(selector: string): boolean {
    const steps = selector.split('>').map((s) => s.trim())
    const last = /^(\*|[\w:-]+)?(?:\.([\w-]+))?(?:\[([\w:-]+)\])?$/.exec(steps.pop()!)
    if (!last) throw new Error(`mini-dom can't read the selector ${selector}`)
    const [, tag, cls, attr] = last
    if (tag && tag !== '*' && tag !== this.tagName) return false
    if (cls && !(this.getAttribute('class') ?? '').split(/\s+/).includes(cls)) return false
    if (attr && !this.hasAttribute(attr)) return false
    return !steps.length || !!this.parentElement?.matches(steps.join('>'))
  }
  querySelectorAll(selector: string): Node_[] {
    return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)])
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null
  }
  closest(selector: string): Node_ | null {
    return this.matches(selector) ? this : (this.parentElement?.closest(selector) ?? null)
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (s: string) =>
  s.replace(/&(#x?)?(\w+);/g, (all, num, name) =>
    num ? String.fromCodePoint(parseInt(name, num === '#x' ? 16 : 10)) : (ENTITIES[name] ?? all))

class MiniDOMParser {
  parseFromString(xml: string) {
    const top = new Node_('#document')
    let at = top
    for (const [, close, tag, attrs, empty, text] of xml.matchAll(
      /<[?!][^>]*>|<(\/)?([\w:-]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/)?>|([^<]+)/g,
    )) {
      if (text !== undefined) at.childNodes.push({ nodeType: 3, textContent: decode(text) })
      else if (close) at = at.parentElement!
      else if (tag) {
        const el = new Node_(tag)
        for (const [, name, a, b] of attrs.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) el.attrs.set(name, decode(a ?? b))
        el.parentElement = at
        at.childNodes.push(el)
        if (!empty) at = el
      }
    }
    return { documentElement: top.children[0] }
  }
}

Object.assign(globalThis, { DOMParser: MiniDOMParser })
