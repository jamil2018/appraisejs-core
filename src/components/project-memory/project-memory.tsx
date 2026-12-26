import { ProjectMemoryPanel } from './project-memory-panel'

export function ProjectMemory({ projectId }: { projectId: string }) {
  if (process.env.APPRAISE_PROJECT_MEMORY_PILOT !== '1') return null
  return <ProjectMemoryPanel key={projectId} projectId={projectId} />
}
