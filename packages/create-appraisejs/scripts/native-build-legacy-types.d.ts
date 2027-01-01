// Type-only compatibility for the archived legacy World referenced by shared
// operation contracts. Included only in the native-only qualification scaffold.
// There is deliberately no JavaScript implementation, runner, or executable.
declare module '@cucumber/cucumber' {
  export interface IWorldOptions {
    attach: (...args: any[]) => unknown
    log: (...args: any[]) => unknown
    link: (...args: any[]) => unknown
    parameters: Record<string, unknown>
  }
  export class World {
    constructor(options: IWorldOptions)
    attach: IWorldOptions['attach']
    log: IWorldOptions['log']
    link: IWorldOptions['link']
    parameters: IWorldOptions['parameters']
  }
  export function setWorldConstructor(constructor: new (...args: any[]) => World): void
  export function setDefaultTimeout(milliseconds: number): void
}
