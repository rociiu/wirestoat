let generation = 0
export const projectGeneration = () => generation
export const nextProjectGeneration = () => ++generation
export const isCurrentProject = (captured: number) => generation === captured
