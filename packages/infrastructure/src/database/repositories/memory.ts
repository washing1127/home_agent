import { memoryQueries } from './queries';
import { type Executor, mutableRepository, appendRepository } from './base';
export function createMemoryRepositories(database: Executor) {
  return {
    memories: { ...mutableRepository(database, 'memories', ["currentVersionId", "status"]), ...memoryQueries(database) },
    memoryVersions: appendRepository(database, 'memory_versions'),
    memoryMembers: appendRepository(database, 'memory_members'),
    memorySuppressions: appendRepository(database, 'memory_suppressions'),
    familyKnowledge: mutableRepository(database, 'family_knowledge', ["currentVersionId", "status"]),
    familyKnowledgeVersions: appendRepository(database, 'family_knowledge_versions'),
    familyKnowledgeApplicableMembers: appendRepository(database, 'family_knowledge_applicable_members'),
  };
}
