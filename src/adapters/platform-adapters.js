/**
 * Platform Adapter Registry & Contracts.
 *
 * ReadPilot's core is framework- and platform-independent.
 * Only adapters that have been implemented and verified are marked `verified: true`.
 */
export const PLATFORM_ADAPTERS = Object.freeze({
  'web-js': {
    name: 'Firebase Modular Web SDK (Node emulator test)',
    status: 'emulator-tested',
    verified: true,
    capabilities: ['query', 'document', 'listener', 'writes', 'L1'],
  },
  'react-native': {
    name: 'React Native (@react-native-firebase/firestore or Web SDK)',
    status: 'interface-only',
    verified: false,
    capabilities: ['query', 'document', 'listener', 'L1'],
    notes: 'Pass custom read/listen wrappers or AsyncStorage adapter; native RN verification pending.',
  },
  flutter: {
    name: 'Flutter (cloud_firestore)',
    status: 'planned',
    verified: false,
    capabilities: [],
    notes: 'Requires Dart SDK port implementing the ReadPilot query-identity and policy contract.',
  },
  android: {
    name: 'Android (Firebase Android SDK / Kotlin)',
    status: 'planned',
    verified: false,
    capabilities: [],
    notes: 'Requires Kotlin SDK port implementing the ReadPilot core contract.',
  },
  ios: {
    name: 'iOS (Firebase iOS SDK / Swift)',
    status: 'planned',
    verified: false,
    capabilities: [],
    notes: 'Requires Swift SDK port implementing the ReadPilot core contract.',
  },
});

/**
 * Helper to create a custom platform adapter (e.g., React Native AsyncStorage or
 * Node Admin SDK) conforming to ReadPilot's query contract.
 */
export function createCustomAdapter({ read, listen = null, descriptor = null, kind = 'query' }) {
  if (typeof read !== 'function') {
    throw new TypeError('Custom adapter requires a read() function');
  }
  return {
    kind,
    read,
    ...(typeof listen === 'function' ? { listen } : {}),
    ...(descriptor ? { descriptor } : {}),
  };
}
