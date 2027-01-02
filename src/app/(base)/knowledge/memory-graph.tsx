'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ReactFlow, Controls, Handle, Position, useReactFlow, type NodeProps, type Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import {
  CircleCheck,
  CirclePause,
  TriangleAlert,
  ArrowUpRight,
  BookOpenCheck,
  Eye,
  Layers,
  LayoutGrid,
} from 'lucide-react'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import type { KnowledgeItem } from '@/services/coordinator/project-knowledge-service'
import { memoryMap, visibleBranch, type MemoryPoint } from './memory-map'

const styles = {
  project: { icon: Layers, color: '#43d5a4', name: 'Project' },
  feature: { icon: LayoutGrid, color: '#bb91fc', name: 'Feature' },
  subfeature: { icon: LayoutGrid, color: '#9887eb', name: 'Subfeature' },
  behavior: { icon: BookOpenCheck, color: '#63b6ff', name: 'Behavior' },
  fact: { icon: Eye, color: '#f4b762', name: 'Observed fact' },
}

type MemoryNode = Node<
  {
    point: MemoryPoint
    dim: boolean
    active: boolean
    preview: (open: boolean) => void
    pin: () => void
    dismiss: () => void
    related: MemoryPoint[]
    collapsed: boolean
    toggle: () => void
  },
  'memory'
>
function Memory({ data, positionAbsoluteX, positionAbsoluteY }: NodeProps<MemoryNode>) {
  const { point, dim, active, preview, pin, dismiss, related } = data
  const { name, color, icon: Icon } = styles[point.kind]
  const { setCenter, getZoom } = useReactFlow()
  const Marker =
    point.evidence === 'blocked' || point.evidence === 'inconclusive'
      ? CirclePause
      : point.evidence === 'defect' || point.evidence === 'regression'
        ? TriangleAlert
        : point.evidence === 'verified'
          ? CircleCheck
          : null
  const hub = point.kind === 'project'
  const feature = point.kind === 'feature' || point.kind === 'subfeature'
  return (
    <>
      <Handle
        isConnectable={false}
        type="target"
        position={Position.Top}
        style={{ left: '50%', top: 28, opacity: 0, pointerEvents: 'none' }}
      />
      <Handle
        isConnectable={false}
        type="source"
        position={Position.Bottom}
        style={{
          left: '50%',
          bottom: 'auto',
          top: 28,
          transform: 'translate(-50%,-50%)',
          opacity: 0,
          pointerEvents: 'none',
        }}
      />
      <Popover
        open={active}
        onOpenChange={(open, event) => {
          if (event.reason === 'trigger-hover') preview(open)
          else if (
            !open &&
            (event.reason === 'outside-press' || event.reason === 'escape-key' || event.reason === 'close-press')
          )
            dismiss()
          else if (!open && event.reason === 'focus-out') preview(false)
        }}
      >
        <PopoverTrigger
          data-memory-trigger=""
          onClick={pin}
          openOnHover
          delay={110}
          closeDelay={420}
          aria-label={[name, point.detail, point.status].filter(Boolean).join(' · ')}
          onFocus={event => {
            if (!event.currentTarget.matches(':focus-visible')) return
            const viewport = event.currentTarget.closest('.react-flow')?.getBoundingClientRect()
            const rect = event.currentTarget.getBoundingClientRect()
            if (
              viewport &&
              (rect.left < viewport.left ||
                rect.right > viewport.right ||
                rect.top < viewport.top ||
                rect.bottom > viewport.bottom)
            )
              void setCenter(positionAbsoluteX + 78, positionAbsoluteY + 28, { zoom: Math.max(0.9, getZoom()) })
          }}
          className="app-focus nodrag nopan group pointer-events-auto flex w-[156px] cursor-pointer flex-col items-center rounded-xl text-center transition-opacity motion-reduce:transition-none"
          style={{ opacity: dim ? 0.32 : 1 }}
        >
          <span className="grid h-14 place-items-center">
            <span
              className="relative grid place-items-center rounded-full border bg-card transition-transform group-hover:scale-110 motion-reduce:transition-none"
              style={{
                color,
                borderColor: color + 'bb',
                width: hub ? 54 : point.kind === 'subfeature' ? 40 : feature ? 46 : 34,
                height: hub ? 54 : point.kind === 'subfeature' ? 40 : feature ? 46 : 34,
                backgroundImage: 'radial-gradient(' + color + '33,transparent)',
                boxShadow:
                  '0 0 0 ' +
                  (active || hub ? 7 : 4) +
                  'px ' +
                  color +
                  '1c, 0 0 ' +
                  (active || hub ? 38 : 18) +
                  'px ' +
                  color +
                  '38',
              }}
            >
              {Marker && (
                <Marker
                  aria-hidden
                  size={16}
                  className="absolute -bottom-1 -right-2 rounded-full bg-background"
                  color={
                    point.evidence === 'blocked' || point.evidence === 'inconclusive'
                      ? '#e2a23e'
                      : point.evidence === 'defect' || point.evidence === 'regression'
                        ? '#fb7185'
                        : '#24b889'
                  }
                />
              )}
              <Icon size={hub ? 25 : feature ? 22 : 17} aria-hidden strokeWidth={2.2} />
            </span>
          </span>
          <span
            className={
              'line-clamp-2 max-w-full rounded-md bg-background/90 px-1.5 leading-[19px] text-foreground ' +
              (hub || feature ? 'text-lg font-semibold' : 'wrap-anywhere text-[15px] font-medium')
            }
          >
            {point.label}
            {data.collapsed ? ' +' : ''}
          </span>
        </PopoverTrigger>
        <PopoverContent
          side={point.x > 0 ? 'right' : point.x < 0 ? 'left' : 'bottom'}
          data-memory-details=""
          sideOffset={0}
          aria-label={name}
          className="max-h-[min(24rem,65vh)] w-[min(21rem,85vw)] space-y-3 overflow-auto"
        >
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Icon size={16} color={color} />
            {name}
            {point.status && <span className="ml-auto">{point.status}</span>}
          </div>
          <p className="wrap-anywhere text-sm leading-5">{point.detail}</p>
          {feature && (
            <button
              className="app-focus rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-accent"
              type="button"
              onClick={data.toggle}
            >
              {data.collapsed ? 'Expand branch' : 'Collapse branch'}
            </button>
          )}
          {point.links.length > 0 && (
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              <span className="w-full text-xs text-muted-foreground">Sources</span>
              {point.links.map(link => (
                <Link
                  className="app-focus inline-flex items-center gap-1 text-xs text-blue-700 hover:underline dark:text-blue-300"
                  key={link.href}
                  href={link.href}
                >
                  {link.label}
                  <ArrowUpRight size={13} />
                </Link>
              ))}
            </div>
          )}
          {related.length > 0 && (
            <div className="space-y-2 border-t border-border pt-2 text-xs">
              <p className="text-muted-foreground">Connected · {related.length}</p>
              {related.map(other => (
                <p key={other.id} className="flex items-baseline gap-2">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: styles[other.kind].color }} />
                  <span className="wrap-anywhere">
                    {point.relations
                      .filter(r => r.id === other.id)
                      .map(r => (
                        <span key={r.label} className="mr-1 text-muted-foreground">
                          {r.label}
                        </span>
                      ))}
                    {other.label}
                    {point.testedWith.includes(other.id) && (
                      <span className="ml-2 text-muted-foreground">Tested together</span>
                    )}
                  </span>
                </p>
              ))}
            </div>
          )}
        </PopoverContent>
      </Popover>
    </>
  )
}
const nodeTypes = { memory: Memory }
const fitOptions = { padding: 0.13, maxZoom: 1.3, minZoom: 0.12 }

function FitExpandedBranch({ expanded }: { expanded: string | null }) {
  const { fitView } = useReactFlow()
  useEffect(() => {
    if (!expanded) return
    const frame = requestAnimationFrame(() => void fitView(fitOptions))
    return () => cancelAnimationFrame(frame)
  }, [expanded, fitView])
  return null
}

export function MemoryGraph({
  entries,
  projectId,
  projectName,
  filters,
}: {
  entries: KnowledgeItem[]
  projectId: string
  projectName: string
  filters: string
}) {
  const [selection, select] = useState<{ id: string; pinned: boolean } | null>(null)
  const focus = selection?.id
  // A preview can become pinned without a new open event from the popover.
  // Handle outside presses consistently for both the canvas and the surrounding workspace.
  useEffect(() => {
    if (!focus) return
    function outside(event: PointerEvent) {
      if (event.target instanceof Element && !event.target.closest('[data-memory-trigger], [data-memory-details]'))
        select(null)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [focus])
  const graph = useMemo(
    () => memoryMap(entries, projectId, projectName, filters),
    [entries, projectId, projectName, filters],
  )
  const [collapsed, setCollapsed] = useState(
    () =>
      new Set(
        graph.nodes.filter(n => n.kind === 'subfeature' && !new URLSearchParams(filters).get('q')).map(n => n.id),
      ),
  )
  const [expanded, setExpanded] = useState<string | null>(null)
  const adjacent = useMemo(() => {
    const neighbors = new Map(graph.nodes.map(p => [p.id, new Set<string>()]))
    for (const { source, target } of graph.edges) {
      neighbors.get(source)?.add(target)
      neighbors.get(target)?.add(source)
    }
    return neighbors
  }, [graph])
  const focused = graph.nodes.find(n => n.id === focus)
  const visible = visibleBranch(graph.edges, collapsed)
  const branch = expanded && !focus ? visibleBranch(graph.edges, collapsed, expanded) : null
  const nodes: MemoryNode[] = graph.nodes
    .filter(node => visible.has(node.id))
    .map(point => ({
      id: point.id,
      type: 'memory',
      position: { x: Math.round(point.x) - 78, y: Math.round(point.y) - 28 },
      data: {
        point,
        collapsed: collapsed.has(point.id),
        toggle: () => {
          select(null)
          setExpanded(collapsed.has(point.id) ? point.id : null)
          setCollapsed(previous => {
            const next = new Set(previous)
            if (next.has(point.id)) next.delete(point.id)
            else next.add(point.id)
            return next
          })
        },
        active: focus === point.id,
        dim: branch
          ? point.kind !== 'project' && !branch.has(point.id)
          : !!focus &&
            focus !== point.id &&
            !adjacent.get(point.id)?.has(focus) &&
            !focused?.testedWith.includes(point.id) &&
            !focused?.relations.some(r => r.id === point.id),
        related: graph.nodes.filter(
          other =>
            adjacent.get(point.id)?.has(other.id) ||
            point.testedWith.includes(other.id) ||
            point.relations.some(r => r.id === other.id),
        ),
        pin: () =>
          select(previous => (previous?.id === point.id && previous.pinned ? null : { id: point.id, pinned: true })),
        dismiss: () => select(previous => (previous?.id === point.id ? null : previous)),
        preview: open =>
          select(previous =>
            previous?.pinned
              ? previous
              : open
                ? { id: point.id, pinned: false }
                : previous?.id === point.id
                  ? null
                  : previous,
          ),
      },
    }))
  const shared = focused
    ? [...new Set([...focused.testedWith, ...focused.relations.map(r => r.id)])].map(id => ({
        id: 'shared-' + id,
        source: focused.id,
        target: id,
      }))
    : []
  const edges = [...graph.edges, ...shared]
    .filter(edge => visible.has(edge.source) && visible.has(edge.target) && !collapsed.has(edge.source))
    .map(edge => {
      const tested = edge.id.startsWith('shared-')
      const lit = edge.source === focus || edge.target === focus
      return {
        ...edge,
        type: 'straight',
        ariaLabel: '',
        style: {
          strokeDasharray: tested ? '5 5' : undefined,
          stroke: tested ? '#43d5a4' : lit ? '#60a5fa' : 'var(--muted-foreground)',
          strokeWidth: lit ? 2 : 1.3,
          opacity: lit ? 1 : focus ? 0.15 : 0.55,
        },
      }
    })
  return (
    <section
      aria-label="Memory graph"
      className="relative isolate h-[clamp(31rem,calc(100dvh-13rem),58rem)] overflow-hidden rounded-2xl border border-border bg-background"
      style={{ backgroundImage: 'radial-gradient(ellipse at 52% 44%,rgba(69,130,220,.09),transparent 70%)' }}
    >
      <ReactFlow<MemoryNode>
        aria-label="Understandings graph"
        onPaneClick={() => setExpanded(null)}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={fitOptions}
        minZoom={0.12}
        maxZoom={2}
        nodesConnectable={false}
        nodesDraggable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: true }}
      >
        <FitExpandedBranch expanded={expanded} />
        <Controls
          orientation="horizontal"
          position="bottom-right"
          showInteractive={false}
          className="[&>button]:border-border! [&>button]:bg-card! [&>button]:fill-foreground! [&>button]:text-foreground! [&>button:hover]:bg-accent! overflow-hidden rounded-lg border border-border"
        />
      </ReactFlow>
      <div className="pointer-events-none absolute inset-x-4 top-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {(['project', 'feature', 'subfeature', 'behavior', 'fact'] as const)
          .filter(kind => graph.nodes.some(p => p.kind === kind))
          .map(kind => (
            <span className="inline-flex items-center gap-1.5 rounded bg-background/80 px-1 py-0.5" key={kind}>
              <span className="size-2 rounded-full" style={{ background: styles[kind].color }} />
              {styles[kind].name}
            </span>
          ))}
      </div>
    </section>
  )
}
