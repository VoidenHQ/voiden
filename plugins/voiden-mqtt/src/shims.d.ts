// Host-provided modules (resolved to window.__voiden_shims__ at build time).
// Typed loosely here so the plugin needs no tiptap devDependency.
declare module '@tiptap/core' {
  export const Node: { create: (config: any) => any }
  export const mergeAttributes: (...attrs: any[]) => any
}
declare module '@tiptap/react' {
  export const NodeViewWrapper: any
  export const ReactNodeViewRenderer: any
}
declare module 'lucide-react' {
  import type { FC, SVGProps } from 'react'
  type Icon = FC<SVGProps<SVGSVGElement> & { size?: number | string }>
  export const ArrowDownLeft: Icon
  export const ArrowUpRight: Icon
  export const ChevronDown: Icon
  export const ChevronRight: Icon
  export const Copy: Icon
  export const Play: Icon
  export const Radio: Icon
  export const RadioTower: Icon
  export const Send: Icon
  export const Unplug: Icon
}
