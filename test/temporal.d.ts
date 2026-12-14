// Firebase 12.19 references the proposed global in its public Timestamp declarations.
// Provide the real polyfill type only to the TS 5.9 test program.
import type {Temporal as Polyfill} from '@js-temporal/polyfill'
declare global {namespace Temporal {type Instant=Polyfill.Instant}}
