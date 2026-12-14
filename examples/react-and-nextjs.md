# React and Next.js

Use [the typed hook](react.ts) inside a client component. Instantiate the SDK once per session and register a listener named list. Give its provider a key that changes with authentication, tenant or permissions. Use shareListener with an explicitly approved grace period to absorb short mount cycles. Dispose the engine on teardown and report terminal listener errors.

For Next.js, [the GET factory](next-route.mjs) accepts application-owned authorization and loading functions. Export its return value as GET. Each request gets a separate instance. The server must validate authorization on every request. The factory has a private no-store policy.

These are integration examples. The React fixture is typechecked. No framework deployment or native runtime verification is implied.
