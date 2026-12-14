interface DemoState {
  before: { calls: number; documents: number };
  after: { calls: number; documents: number; documentsSaved: number; reduction: number };
  events: Array<{ key: string; source: string; duration: number; before: number; after: number }>;
}
export function runDemo(options?: {
  requests?: number;
  delay?: number;
  onUpdate?: (state: DemoState) => void;
}): Promise<DemoState>;
