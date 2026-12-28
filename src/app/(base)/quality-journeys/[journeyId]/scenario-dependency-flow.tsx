'use client'

import { Background, Controls, ReactFlow, type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'

export default function ReadonlyFlow({ edges, nodes }: { edges: Edge[]; nodes: Node[] }) {
  return (
    <ReactFlow
      edges={edges}
      elementsSelectable={false}
      fitView
      fitViewOptions={{ padding: 0.16, maxZoom: 1 }}
      minZoom={0.15}
      nodes={nodes}
      nodesConnectable={false}
      nodesDraggable={false}
      proOptions={{ hideAttribution: true }}
    >
      <Background />
      <Controls showInteractive={false} />
    </ReactFlow>
  )
}
