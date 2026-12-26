/** Who a request acts for, taken from its API key: never from the request body. */
export interface Principal {
  projectId: string;
  keyId: string;
  keyName: string;
  scopes: string[];
}
