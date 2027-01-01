import type { Node } from '@xyflow/react'

import type { FlowBlock } from '@/types/diagram/diagram'

import { isAddNodePromptNode } from './flow-add-node-prompt-helpers'

export type FlowBlockBounds = FlowBlock & {
  x: number
  y: number
  width: number
  height: number
}

function normalizeFlowBlocks(flowBlocks: FlowBlock[], validNodeIds?: Set<string>): FlowBlock[] {
  return flowBlocks
    .map(block => {
      const nodeIds = Array.from(new Set(block.nodeIds.filter(nodeId => !validNodeIds || validNodeIds.has(nodeId))))
      return {
        id: block.id,
        name: block.name.trim() || 'Untitled block',
        nodeIds,
      }
    })
    .filter(block => block.nodeIds.length >= 2)
}

export function getFlowBlockBounds(nodes: Node[], flowBlocks: FlowBlock[]): FlowBlockBounds[] {
  const nodeById = new Map(nodes.filter(node => !isAddNodePromptNode(node)).map(node => [node.id, node]))

  return normalizeFlowBlocks(flowBlocks, new Set(nodeById.keys())).flatMap(block => {
    const blockNodes = block.nodeIds.map(nodeId => nodeById.get(nodeId)).filter((node): node is Node => Boolean(node))
    if (blockNodes.length < 2) {
      return []
    }

    const padding = 32
    const minX = Math.min(...blockNodes.map(node => node.position.x))
    const minY = Math.min(...blockNodes.map(node => node.position.y))
    const maxX = Math.max(...blockNodes.map(node => node.position.x + (node.measured?.width ?? node.width ?? 260)))
    const maxY = Math.max(...blockNodes.map(node => node.position.y + (node.measured?.height ?? node.height ?? 160)))

    return [
      {
        ...block,
        x: minX - padding,
        y: minY - padding,
        width: maxX - minX + padding * 2,
        height: maxY - minY + padding * 2,
      },
    ]
  })
}
