import { type Executor, mutableRepository, appendRepository } from './base';
export function createExaminationsRepositories(database: Executor) {
  return {
    examinationReports: mutableRepository(database, 'examination_reports', ["currentVersionId", "confirmationStatus", "reportDate", "institution", "reportType", "primaryAttachmentId"]),
    examinationReportVersions: appendRepository(database, 'examination_report_versions'),
    examinationItems: mutableRepository(database, 'examination_items', ["numericResult", "categoricalResult", "normalizedItemCode", "normalizedUnit", "referenceLow", "referenceHigh", "confirmationStatus", "currentRevisionNo"]),
    examinationItemRevisions: appendRepository(database, 'examination_item_revisions'),
    nutritionEstimates: appendRepository(database, 'nutrition_estimates'),
    nutritionItems: appendRepository(database, 'nutrition_items'),
  };
}
