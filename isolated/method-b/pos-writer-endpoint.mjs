// The authenticated authorizer checks the principal's access to the specific
// native sale, action and operation. It supplies a server-side writer token.
// The writer retains responsibility for the atomic inventory/receipt check.
export function createPosWriterEndpoint({authorize, execute}) {
  if (typeof authorize !== 'function' || typeof execute !== 'function') {
    throw new Error('pos-writer-endpoint-unconfigured');
  }
  return async (credential, input, options) => {
    const operation = structuredClone(input);
    const lookupOnly = options?.lookupOnly;
    if (!['pos','cancel'].includes(operation?.action) || typeof lookupOnly !== 'boolean') {
      throw new Error('pos-writer-request-denied');
    }
    const token = await authorize(credential, structuredClone(operation), {lookupOnly});
    if (typeof token !== 'string' || !token) throw new Error('pos-writer-request-denied');
    // Identity is supplied by the authenticated API, never the request body.
    return execute(token, operation, {lookupOnly,principal:structuredClone(credential)});
  };
}

