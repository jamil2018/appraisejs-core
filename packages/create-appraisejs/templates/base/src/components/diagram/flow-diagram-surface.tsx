'use client'

import {
  Background,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react'
import { Boxes, Check, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, type MutableRefObject, type ReactNode, type RefObject } from 'react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import type { FlowBlock } from '@/types/diagram/diagram'
import type { StepDefinitionOption } from '@/types/step-definition-option'

import type { AuthoredFlow } from './authored-flow-model'
import { getFlowBlockBounds } from './flow-block-helpers'
import { FlowDiagramBlockOverlays } from './flow-diagram-block-overlays'
import { StepDefinitionPicker } from './step-definition-picker'

export type DiagramNodeData = {
  label: string
  gherkinStep?: string
  parameters: Array<{ name: string; value: string }>
  onEdit: (nodeId: string) => void
  onInsert: (nodeId: string) => void
  onRemove: (nodeId: string) => void
  hasIncomingConnector: boolean
  hasOutgoingConnector: boolean
  blockId?: string
  blockName?: string
}

function FlowStepNode({ id, data, selected }: NodeProps<Node<DiagramNodeData>>) {
  return (
    <div className="relative w-[31rem]">
      {data.hasIncomingConnector ? (
        <Handle
          type="target"
          position={Position.Left}
          id="target"
          className="z-20 !size-3 !border-2 !border-selection !bg-background"
          aria-label={`Connect before ${data.label}`}
        />
      ) : null}
      <Card
        className={cn(
          'relative w-[28rem] overflow-hidden bg-card p-0 shadow-xl ring-1',
          selected ? 'border-selection ring-selection' : 'border-border ring-border',
        )}
      >
        <CardHeader className="flex-row items-start justify-between gap-4 p-4">
          <div className="min-w-0">
            <CardTitle>{data.label}</CardTitle>
            {selected ? (
              <span className="mt-2 flex items-center gap-1 text-xs font-medium text-selection">
                <Check className="size-3" aria-hidden /> Selected
              </span>
            ) : null}
            {data.blockName ? (
              <Badge variant="outline" className="mt-2 border-selection-border bg-selection-surface text-selection">
                Block: {data.blockName}
              </Badge>
            ) : null}
          </div>
          <div className="nodrag flex shrink-0 gap-2" data-node-actions>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="Edit"
              data-invocation-edit={id}
              onClick={() => data.onEdit(id)}
            >
              <Pencil aria-hidden />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label={`Remove ${data.label}`}
              className="text-danger hover:border-danger-border hover:bg-danger-surface hover:text-danger"
              onClick={() => data.onRemove(id)}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        </CardHeader>
        <Separator />
        <CardContent className="flex flex-col gap-3 p-4">
          {data.gherkinStep ? (
            <p className="rounded-lg bg-secondary px-3 py-2 text-sm leading-relaxed text-foreground">
              {data.gherkinStep}
            </p>
          ) : null}
          <div aria-label={`${data.label} parameters`}>
            <p className="mb-2 text-xs font-medium text-muted-foreground">Parameters</p>
            {data.parameters.length > 0 ? (
              <dl className="grid grid-cols-2 gap-2">
                {data.parameters.map(parameter => (
                  <div key={parameter.name} className="min-w-0 rounded-lg border border-border bg-background px-3 py-2">
                    <dt className="truncate text-xs text-muted-foreground">{parameter.name}</dt>
                    <dd className="mt-1 truncate font-mono text-xs font-medium text-foreground" title={parameter.value}>
                      {parameter.value}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">No parameters configured</p>
            )}
          </div>
        </CardContent>
      </Card>
      {data.hasOutgoingConnector ? (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="source"
            className="!left-[28rem] !right-auto z-20 !size-3 !-translate-x-1/2 !-translate-y-1/2 !border-2 !border-selection !bg-background"
            aria-label={`Connect after ${data.label}`}
          />
          <div
            className="nodrag nopan absolute left-[28rem] top-1/2 z-10 flex -translate-y-1/2 items-center"
            data-edge-insert
          >
            <span className="h-0.5 w-7 bg-info" aria-hidden />
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="relative z-10 size-7 rounded-full border-selection-border bg-selection-surface text-selection shadow-md hover:border-selection hover:bg-selection-surface hover:text-selection"
              aria-label={`Add connected step after ${data.label}`}
              data-invocation-insert={id}
              onClick={() => data.onInsert(id)}
            >
              <Plus aria-hidden />
            </Button>
          </div>
        </>
      ) : null}
    </div>
  )
}

const nodeTypes = { flowStep: FlowStepNode }

type FlowAuthoringSidebarProps = {
  definitions: StepDefinitionOption[]
  value?: StepDefinitionOption
  onDefinitionChange: (definition?: StepDefinitionOption) => void
  children?: ReactNode
  showReusableSteps?: boolean
}

export function FlowAuthoringSidebar({
  definitions,
  value,
  onDefinitionChange,
  children,
  showReusableSteps,
}: FlowAuthoringSidebarProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex flex-col gap-4">
        <StepDefinitionPicker
          id="graph-step-definition"
          definitions={definitions}
          showReusableSteps={showReusableSteps}
          value={value}
          onChange={onDefinitionChange}
        />
        {children}
      </div>
    </div>
  )
}

type FlowNodeSearchProps = {
  isOpen: boolean
  query: string
  results: AuthoredFlow
  nodes: Node<DiagramNodeData>[]
  flowInstanceRef: RefObject<ReactFlowInstance<Node<DiagramNodeData>, Edge> | null>
  onQueryChange: (query: string) => void
  onEdit: (nodeId: string) => void
  onClose: () => void
}

export function FlowNodeSearch({
  isOpen,
  query,
  results,
  nodes,
  flowInstanceRef,
  onQueryChange,
  onEdit,
  onClose,
}: FlowNodeSearchProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (isOpen) inputRef.current?.focus()
  }, [isOpen])
  if (!isOpen) return null

  const selectResult = (nodeId: string) => {
    const graphNode = nodes.find(node => node.id === nodeId)
    if (graphNode) {
      flowInstanceRef.current?.setCenter(graphNode.position.x + 120, graphNode.position.y + 60, {
        zoom: 1.15,
        duration: 250,
      })
    }
    onEdit(nodeId)
    onClose()
  }

  return (
    <div className="rounded-lg border p-2" data-node-search-root="true">
      <label className="sr-only" htmlFor="flow-node-search">
        Search flow nodes
      </label>
      <input
        id="flow-node-search"
        ref={inputRef}
        className="h-9 w-full rounded-lg border bg-background px-2 text-sm"
        placeholder="Search graph nodes"
        value={query}
        onChange={event => onQueryChange(event.target.value)}
      />
      {results.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {results.map(item => (
            <Button
              key={item.nodeId}
              type="button"
              size="sm"
              variant="outline"
              onClick={() => selectResult(item.nodeId)}
            >
              {item.node.label}
            </Button>
          ))}
        </div>
      ) : query ? (
        <p className="mt-2 text-sm text-muted-foreground">No graph nodes match.</p>
      ) : null}
    </div>
  )
}

type FlowBlocksPanelProps = {
  flowBlocks: FlowBlock[]
  nodes: Node<DiagramNodeData>[]
  onRename: (blockId: string, name: string) => void
  onDelete: (blockId: string) => void
  onUpdateMembership: (blockId: string, nodeIds: string[]) => void
  blockInputRefs: MutableRefObject<Record<string, HTMLInputElement | null>>
}

function FlowBlocksPanel({
  flowBlocks,
  nodes,
  onRename,
  onDelete,
  onUpdateMembership,
  blockInputRefs,
}: FlowBlocksPanelProps) {
  if (flowBlocks.length === 0) return null
  return (
    <Panel position="top-left" className="pointer-events-auto m-3 flex max-w-80 flex-col gap-2">
      {flowBlocks.map(block => (
        <div
          key={block.id}
          role="group"
          aria-label={`${block.name} flow block`}
          className="rounded-lg border border-selection-border bg-background p-2 shadow-sm"
        >
          <label className="sr-only" htmlFor={`flow-block-${block.id}`}>
            Rename {block.name} block
          </label>
          <input
            id={`flow-block-${block.id}`}
            ref={input => {
              blockInputRefs.current[block.id] = input
            }}
            className="h-7 w-full rounded border bg-background px-2 text-xs"
            value={block.name}
            onChange={event => onRename(block.id, event.target.value)}
          />
          <div className="mt-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{block.nodeIds.length} graph nodes</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Delete ${block.name} block`}
              className="text-danger hover:bg-danger-surface hover:text-danger"
              onClick={() => onDelete(block.id)}
            >
              Delete
            </Button>
          </div>
          <fieldset className="mt-2 space-y-1">
            <legend className="text-xs text-muted-foreground">Block membership</legend>
            {nodes.map(node => {
              const checked = block.nodeIds.includes(node.id)
              const assignedElsewhere = node.data.blockId && node.data.blockId !== block.id
              return (
                <label
                  key={node.id}
                  className={cn(
                    'flex items-center gap-1 text-xs',
                    assignedElsewhere ? 'text-muted-foreground' : 'text-foreground',
                  )}
                >
                  <input
                    type="checkbox"
                    className="accent-selection disabled:cursor-not-allowed"
                    checked={checked}
                    disabled={Boolean(assignedElsewhere)}
                    onChange={() =>
                      onUpdateMembership(
                        block.id,
                        checked ? block.nodeIds.filter(nodeId => nodeId !== node.id) : [...block.nodeIds, node.id],
                      )
                    }
                  />
                  {node.data.label}
                </label>
              )
            })}
          </fieldset>
        </div>
      ))}
    </Panel>
  )
}

type FlowGraphCanvasProps = {
  nodes: Node<DiagramNodeData>[]
  edges: Edge[]
  flowBlocks: FlowBlock[]
  layoutRefreshKey?: string | number | boolean
  flowInstanceRef: RefObject<ReactFlowInstance<Node<DiagramNodeData>, Edge> | null>
  onConnect: (connection: Connection) => void
  onReconnect: (edge: Edge, connection: Connection) => void
  onNodesChange: (changes: NodeChange<Node<DiagramNodeData>>[]) => void
  onNodeDragStop: (event: unknown, node: Node<DiagramNodeData>) => void
  isValidConnection: (connection: Connection | Edge) => boolean
  onRenameBlock: (blockId: string, name: string) => void
  onDeleteBlock: (blockId: string) => void
  onUpdateBlockMembership: (blockId: string, nodeIds: string[]) => void
  onAddFirst: () => void
  canAddFirst: boolean
}

function EmptyFlowCanvas({ canAddFirst, onAddFirst }: Pick<FlowGraphCanvasProps, 'canAddFirst' | 'onAddFirst'>) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <button
        type="button"
        data-invocation-insert="first"
        aria-label="Add first step"
        className="group flex min-h-32 w-72 flex-col items-center justify-center rounded-xl border border-border bg-card p-5 text-center shadow-none transition-[border-color,background-color,transform,box-shadow] hover:-translate-y-0.5 hover:border-selection-border hover:bg-selection-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
        disabled={!canAddFirst}
        onClick={onAddFirst}
      >
        <span className="flex size-10 items-center justify-center rounded-full border border-selection-border bg-selection-surface text-selection shadow-none">
          <Plus aria-hidden />
        </span>
        <span className="mt-3 text-sm font-medium text-foreground">Add first step</span>
        <span className="mt-1 text-xs text-muted-foreground">
          {canAddFirst ? 'Open step details to configure this node' : 'No ready Step Definitions are available'}
        </span>
      </button>
    </div>
  )
}

function PopulatedFlowCanvas({
  nodes,
  edges,
  flowBlocks,
  layoutRefreshKey,
  flowInstanceRef,
  onConnect,
  onReconnect,
  onNodesChange,
  onNodeDragStop,
  isValidConnection,
  onRenameBlock,
  onDeleteBlock,
  onUpdateBlockMembership,
}: Omit<FlowGraphCanvasProps, 'onAddFirst' | 'canAddFirst'>) {
  const blockInputRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const focusBlockEditor = useCallback((blockId: string) => blockInputRefs.current[blockId]?.focus(), [])
  const flowBlockBounds = getFlowBlockBounds(nodes, flowBlocks)
  return (
    <ReactFlow
      key={String(layoutRefreshKey ?? 'default')}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      className="[--xy-connectionline-stroke-width:2] [--xy-connectionline-stroke:rgb(var(--selection-rgb))] [--xy-edge-stroke-selected:rgb(var(--selection-rgb))] [--xy-edge-stroke-width:2] [--xy-edge-stroke:rgb(var(--info-rgb))]"
      fitView
      fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
      onConnect={onConnect}
      onReconnect={onReconnect}
      onNodesChange={onNodesChange}
      onNodeDragStop={onNodeDragStop}
      isValidConnection={isValidConnection}
      onInit={instance => {
        flowInstanceRef.current = instance
      }}
      proOptions={{ hideAttribution: true }}
    >
      <Background />
      <Controls />
      <FlowDiagramBlockOverlays
        flowBlockBounds={flowBlockBounds}
        onEditBlock={block => focusBlockEditor(block.id)}
        onDeleteBlock={onDeleteBlock}
      />
      <FlowBlocksPanel
        flowBlocks={flowBlocks}
        nodes={nodes}
        onRename={onRenameBlock}
        onDelete={onDeleteBlock}
        onUpdateMembership={onUpdateBlockMembership}
        blockInputRefs={blockInputRefs}
      />
    </ReactFlow>
  )
}

export function FlowGraphCanvas(props: FlowGraphCanvasProps) {
  return (
    <div className="relative min-h-80 flex-1 overflow-hidden rounded-xl border border-border bg-card shadow-none">
      {props.nodes.length > 0 ? (
        <PopulatedFlowCanvas {...props} />
      ) : (
        <EmptyFlowCanvas canAddFirst={props.canAddFirst} onAddFirst={props.onAddFirst} />
      )}
    </div>
  )
}

type FlowBlockControlsProps = {
  enabled: boolean
  disabled?: boolean
  blockName: string
  selectedNodeCount: number
  onNameChange: (name: string) => void
  onCreate: () => void
}

export function FlowBlockControls({
  enabled,
  disabled = false,
  blockName,
  selectedNodeCount,
  onNameChange,
  onCreate,
}: FlowBlockControlsProps) {
  if (!enabled) return null
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button type="button" size="icon" variant="outline" aria-label="Create flow block" disabled={disabled}>
            <Boxes aria-hidden />
          </Button>
        }
      />
      <PopoverContent align="end" className="flex w-72 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">Create flow block</p>
          <p className="text-xs text-muted-foreground">Name a block for the selected graph nodes.</p>
        </div>
        <input
          aria-label="Flow block name"
          className="h-9 rounded-lg border bg-background px-2 text-sm"
          value={blockName}
          onChange={event => onNameChange(event.target.value)}
          placeholder="Block name"
        />
        <Button type="button" size="sm" disabled={selectedNodeCount < 2} onClick={onCreate}>
          <Boxes data-icon="inline-start" aria-hidden />
          Group selected nodes
        </Button>
      </PopoverContent>
    </Popover>
  )
}
