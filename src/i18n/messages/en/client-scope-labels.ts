/** English catalogue: the kernel's client scopes, as an operator picks them (#221). */
export const enKernelClientScopeLabels: Readonly<Record<string, string>> = {
  "kernel_client_scope.public_read.label": "Public reads, counted as this client",
  "kernel_client_scope.public_read.description":
    "Its anonymous GET and HEAD requests are counted against this client, at its own rate (or 300 a minute per route), instead of against the address they come from. For a storefront's server that reads for many visitors from one address. It grants nothing else: no route a visitor could not already read.",
};
