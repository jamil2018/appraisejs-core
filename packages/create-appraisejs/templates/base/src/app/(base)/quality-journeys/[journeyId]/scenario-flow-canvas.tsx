'use client'

import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useEffect, useRef, useState, type FocusEvent } from 'react'

import { cn } from '@/lib/utils'

import { scenarioFlowIcons, type ScenarioFlowIcon } from './scenario-flow-icons'

const nodeWidth = 184
const nodeSpacing = 228
const initialZoom = 0.9
const nodeMinHeight = 104
const canvasInset = 24
const controlsSpace = 40

export type ScenarioFlowNode = {
  title: string
  subtitle?: string
  kind: ScenarioFlowIcon
}

type FlowNode = Node<
  ScenarioFlowNode & { index: number; active: boolean; last: boolean; onSelect: (index: number) => void },
  'scenario'
>

function ScenarioNode({ id, data, positionAbsoluteX, positionAbsoluteY }: NodeProps<FlowNode>) {
  const Icon = scenarioFlowIcons[data.kind]
  const { getNode, getZoom, setCenter } = useReactFlow<FlowNode>()

  function revealFocusedNode(event: FocusEvent<HTMLButtonElement>) {
    if (!event.currentTarget.matches(':focus-visible')) return
    const canvas = event.currentTarget.closest('[data-scenario-flow-canvas]')?.getBoundingClientRect()
    if (!canvas) return
    const node = event.currentTarget.getBoundingClientRect()
    if (node.left >= canvas.left && node.right <= canvas.right) return
    void setCenter(positionAbsoluteX + nodeWidth / 2, positionAbsoluteY + (getNode(id)?.measured?.height ?? 104) / 2, {
      zoom: getZoom(),
    })
  }

  return (
    <>
      {data.index > 0 && (
        <Handle
          className="pointer-events-none size-2 border-2 border-muted-foreground bg-background"
          isConnectable={false}
          position={Position.Left}
          type="target"
        />
      )}
      <button
        aria-label={`${data.index + 1}. ${data.title}`}
        aria-pressed={data.active}
        className={cn(
          'app-focus nodrag nopan pointer-events-auto relative flex min-h-[104px] w-full flex-col gap-1 rounded-xl border bg-card p-3 text-left shadow-sm transition-[background-color,border-color,box-shadow,transform] duration-200 motion-reduce:transition-none',
          data.active
            ? 'border-selection-border/70 bg-selection-surface shadow-[0_0_0_1px_rgb(var(--selection-border-rgb)/0.35)]'
            : 'border-border/45 hover:-translate-y-0.5 hover:border-border/80 hover:shadow-md',
        )}
        onClick={() => data.onSelect(data.index)}
        onFocus={revealFocusedNode}
        title={data.title}
        type="button"
      >
        <span className="flex w-full items-center justify-between gap-2">
          <Icon aria-hidden="true" className={cn('size-5', data.active ? 'text-selection' : 'text-muted-foreground')} />
          <span className="font-mono text-[11px] text-muted-foreground">{data.index + 1}</span>
        </span>
        <span className="w-full text-xs font-semibold leading-snug [overflow-wrap:anywhere]">{data.title}</span>
        {data.subtitle && (
          <span className="w-full truncate text-[11px] text-muted-foreground" title={data.subtitle}>
            {data.subtitle}
          </span>
        )}
      </button>
      {!data.last && (
        <Handle
          className="pointer-events-none size-2 border-2 border-muted-foreground bg-background"
          isConnectable={false}
          position={Position.Right}
          type="source"
        />
      )}
    </>
  )
}

const nodeTypes = { scenario: ScenarioNode }
const edgeColor = 'rgb(var(--muted-foreground-rgb) / 0.6)'

function MeasureScenarioNodes({ onMeasure }: { onMeasure: (height: number) => void }) {
  const height = useStore(state => {
    let tallest = nodeMinHeight
    for (const node of state.nodeLookup.values()) tallest = Math.max(tallest, node.measured.height ?? 0)
    return tallest
  })
  useEffect(() => onMeasure(height), [height, onMeasure])
  return null
}

type CanvasProps = {
  items: ScenarioFlowNode[]
  label: string
  selectedIndex: number
  onSelect: (index: number) => void
}

export function ScenarioFlowCanvas({ items, label, selectedIndex, onSelect }: CanvasProps) {
  const canvas = useRef<HTMLDivElement>(null)
  const [initialIndex] = useState(selectedIndex)
  const [nodeHeight, setNodeHeight] = useState(nodeMinHeight)
  const nodes: FlowNode[] = items.map((item, index) => ({
    id: `node-${index}`,
    type: 'scenario',
    position: { x: index * nodeSpacing, y: 0 },
    width: nodeWidth,
    data: { ...item, index, active: index === selectedIndex, last: index === items.length - 1, onSelect },
  }))
  const edges: Edge[] = nodes.slice(1).map((target, index) => ({
    id: `sequence-${index}`,
    source: nodes[index].id,
    target: target.id,
    type: 'straight',
    style: { stroke: edgeColor, strokeWidth: 1.5 },
    markerEnd: { type: MarkerType.ArrowClosed, color: edgeColor, width: 14, height: 14 },
  }))

  return (
    <div
      aria-label={label}
      className="min-w-0 overflow-hidden rounded-xl border border-border/35 bg-muted/20"
      data-scenario-flow-canvas
      ref={canvas}
      role="region"
    >
      <div
        className="h-48 sm:h-56"
        style={{ minHeight: Math.ceil(nodeHeight * initialZoom) + canvasInset + controlsSpace }}
      >
        <ReactFlow
          aria-label={label}
          className="[--xy-controls-box-shadow:none] [--xy-controls-button-background-color-hover:rgb(var(--muted-rgb))] [--xy-controls-button-background-color:rgb(var(--card-rgb))] [--xy-controls-button-border-color:rgb(var(--border-rgb))] [--xy-controls-button-color:rgb(var(--foreground-rgb))] [&_.react-flow__controls]:overflow-hidden [&_.react-flow__controls]:rounded-md [&_.react-flow__controls]:border [&_.react-flow__controls_button:focus-visible]:outline-2 [&_.react-flow__controls_button:focus-visible]:-outline-offset-2 [&_.react-flow__controls_button:focus-visible]:outline-ring"
          defaultViewport={{ x: canvasInset, y: canvasInset, zoom: initialZoom }}
          edges={edges}
          edgesFocusable={false}
          elementsSelectable={false}
          maxZoom={1.5}
          minZoom={0.2}
          nodes={nodes}
          nodesConnectable={false}
          nodesDraggable={false}
          nodesFocusable={false}
          nodeTypes={nodeTypes}
          onInit={({ setViewport }) => {
            const width = canvas.current?.clientWidth ?? nodeWidth + 2 * canvasInset
            const zoom = Math.max(0.2, Math.min(initialZoom, (width - 2 * canvasInset) / nodeWidth))
            const graphWidth = ((items.length - 1) * nodeSpacing + nodeWidth) * zoom
            const overflow = Math.max(0, graphWidth + 2 * canvasInset - width)
            const offset = Math.min(initialIndex * nodeSpacing * zoom, overflow)
            void setViewport({ x: canvasInset - offset, y: canvasInset, zoom })
          }}
          preventScrolling={false}
          proOptions={{ hideAttribution: true }}
          zoomOnDoubleClick={false}
          zoomOnScroll={false}
        >
          <MeasureScenarioNodes onMeasure={setNodeHeight} />
          <Background color="rgb(var(--muted-foreground-rgb) / 0.35)" gap={20} size={1.25} />
          <Controls orientation="horizontal" position="bottom-right" showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  )
}
