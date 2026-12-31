/**
 * Contract for project-scoped main-process services owned by Controller.
 * Implementing this interface guarantees consistent cleanup on project switch and app shutdown.
 */
export interface ProjectScopedService {
  onBeforeProjectSwitch?(): void
  onAfterProjectSwitch?(projectId: string): void
  dispose?(): void
}

/** Coordinates lifecycle transitions across registered project-scoped services. */
export class ProjectLifecycleCoordinator {
  private readonly services: ProjectScopedService[] = []

  register<T extends ProjectScopedService>(service: T): T {
    this.services.push(service)
    return service
  }

  beforeProjectSwitch(): void {
    for (const s of this.services) s.onBeforeProjectSwitch?.()
  }

  afterProjectSwitch(projectId: string): void {
    for (const s of this.services) s.onAfterProjectSwitch?.(projectId)
  }

  dispose(): void {
    for (const s of this.services) s.dispose?.()
  }
}
