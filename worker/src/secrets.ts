/** What the brain Worker may ask of brain-secrets. Values leave only through fetchValues. */
export interface SecretLink { id: string; name: string; project: string }
export interface SecretGrant { user_id: number; secret_id: string; name: string; project: string; suspended: number }
export interface SecretsApi {
  /** Names and ids in the shared project, with the brain project each one is linked to. */
  list(): Promise<{ id: string; name: string; project: string | null }[]>;
  /** Returns the people who have fetched it; they still know the value. */
  link(id: string, project: string | null, by: number): Promise<number[]>;
  links(project: string | null): Promise<SecretLink[]>;
  grant(user: number, ids: string[], by: number): Promise<void>;
  /** Returns the names the person has fetched before; those values should be rotated. */
  revoke(user: number, ids: string[] | null, by: number): Promise<string[]>;
  grants(user: number | null): Promise<SecretGrant[]>;
  confirmGrants(by: number): Promise<number>;
  log(limit: number): Promise<{ at: string; user_id: number; action: string; name: string }[]>;
  fetchValues(user: number, project: string, owner: boolean): Promise<{ name: string; value: string }[]>;
  dump(): Promise<Record<string, unknown[]>>;
  canary(): Promise<string>;
}
