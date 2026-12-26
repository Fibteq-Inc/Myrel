/** Query keys shared between screens and the live socket (which invalidates them). */
export const filesQueryKey = (server: string, projectId: string) => ["files", server, projectId] as const;
/** The project's instructions and memory notes. */
export const instructionsQueryKey = (server: string, projectId: string) => ["instructions", server, projectId] as const;
export const memoryQueryKey = (server: string, projectId: string) => ["memory", server, projectId] as const;
/** Whether the chat offers to get to know the project; under its repositories, as connecting one can make it due. */
export const tourQueryKey = (server: string, projectId: string) => ["projects", server, projectId, "repos", "tour"] as const;
/** The project's local folder and the person's computers, refreshed when the folder or its computer changes. */
export const workspaceQueryKey = (server: string, projectId: string) => ["workspace", server, projectId] as const;
export const runnersQueryKey = (server: string) => ["runners", server] as const;
