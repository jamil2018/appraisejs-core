import { reviewablePath } from '@/lib/repository-collaboration/review-text'
import { normalized } from './feature-knowledge'

export const words = (text: string) =>
  new Set(
    normalized(text.replace(/([a-z])([A-Z])/g, '$1 $2'))
      .split(/[^\p{L}\p{N}]+/u)
      .filter(
        w =>
          w.length > 1 &&
          ![
            'with',
            'from',
            'this',
            'that',
            'the',
            'and',
            'when',
            'then',
            'test',
            'tests',
            'check',
            'should',
            'verify',
            'given',
            'for',
            'page',
            'src',
            'app',
            'index',
          ].includes(w),
      ),
  )

export function safePath(path: string) {
  return (
    reviewablePath(path) &&
    /^[\p{L}\p{N}._/@+ ()[\]~-]+$/u.test(path) &&
    !path
      .split('/')
      .some(
        part =>
          !part ||
          part.startsWith('.') ||
          part === 'node_modules' ||
          part === 'vendor' ||
          part === 'dist' ||
          part === 'build' ||
          part === 'automation',
      )
  )
}
