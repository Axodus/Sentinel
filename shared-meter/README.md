# Shared Public Meter

Isolated source for the existing Sentinel public market-data accounting module.
This directory is a reference for future integration; it does not start a service,
grant network access, or change the Sentinel or Compass runtime.

`shared-public-meter.mjs` provides request-weight lookup, durable reservations,
observed usage and backoff, and a bounded Core reservation primitive. It uses
Node.js built-ins and a caller-provided, private journal directory. The caller
must establish the consumer's identity and authority before invoking a
reservation; this module alone is not an authenticated gateway.

The copied source is unchanged. Its SHA-256 is
`34fc9d5c30b4309244dd26731b61a797f7fb9b1a9413bbdd71035081893b3c53`.
No installed journal, host configuration, credentials, or operational binding is
included. Existing limits and reservation semantics are unchanged.
