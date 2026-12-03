import { eventQueries } from './queries';
import { type Executor, mutableRepository, appendRepository } from './base';
export function createHealthEventsRepositories(database: Executor) {
  return {
    healthEvents: { ...mutableRepository(database, 'health_events', ["eventDataJson", "occurredStartAt", "occurredEndAt", "timePrecision", "timezone", "originalTimeExpression", "eventState", "confirmationStatus", "currentRevisionNo", "supersededByEventId", "normalizedText", "keywords"]), ...eventQueries(database) },
    healthEventRevisions: appendRepository(database, 'health_event_revisions'),
    healthEventMembers: appendRepository(database, 'health_event_members'),
    healthEventMemberDetails: mutableRepository(database, 'health_event_member_details', ["detailJson", "occurredStartAt", "occurredEndAt", "timePrecision", "confirmationStatus", "currentRevisionNo"]),
    healthEventRelations: appendRepository(database, 'health_event_relations'),
  };
}
