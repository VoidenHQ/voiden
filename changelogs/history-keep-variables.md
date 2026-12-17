# History saves variable names instead of their values

## Security
- History entries save `{{NAME}}` where a request used a variable, including where the response
  repeats the value. History > Export all and History > Copy as cURL follow.

## Notes
- Values shorter than 6 characters are not replaced.
- Entries saved before this change are not rewritten.
- Not covered: values that did not come from a variable (such as cookies), and WebSocket/gRPC sessions.
