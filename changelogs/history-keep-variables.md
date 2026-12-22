# History saves variable names instead of their values

## Security
- History entries save `{{NAME}}` where a request used a variable, including `{{process.NAME}}`,
  Basic auth and OAuth 2 tokens, and where the response repeats the value. History > Export all follows.
  WebSocket and gRPC sessions are covered too.
- Entries saved by earlier versions are updated the same way, once, when a file's history is first read.
- History > Copy as cURL fills in the variables from the environment the request ran in, even when
  another one is active. If that environment no longer exists, the names are left in and a notice says so.
- History entries save the name of the environment they ran in. Replay switches to that environment
  and says so; if it no longer exists, a warning offers to replay with the active one instead.
- A replayed request can use the `.env` variables of the original file's folder.

## Notes
- In responses, and for values already filled in when history sees them, values shorter than 6
  characters are not replaced. Values shorter than 16 characters and numbers are only replaced as whole words.
- A number that stands on its own in a JSON response is kept, so the saved response stays valid JSON.
- Basic auth is saved as the base64 of `{{USER}}:{{PASS}}`. Replay and Export turn it back into an auth block.
- Updating an old entry can't be undone. It finds only values your variables still hold, so an expired
  token or a changed password stays in the entry; delete those entries if that matters.
- Not covered: values that did not come from a variable, such as cookies.
