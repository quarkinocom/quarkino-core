import type { TemplateWithStructure } from "../../repositories/content/layout-template.repository.js";

/** The wire shape of a layout template (M46 T46.2a). */
export function toLayoutTemplateDTO(template: TemplateWithStructure) {
  return {
    id: template.id,
    key: template.key,
    name: template.name,
    description: template.description,
    contentTypeId: template.contentTypeId,
    contentTypeName: template.contentType?.name ?? null,
    isSeeded: template.isSeeded,
    rows: template.rows.map((row) => ({
      id: row.id,
      shape: row.shape,
      sortOrder: row.sortOrder,
      depth: row.depth,
      parentBlockId: row.parentBlockId,
      columns: row.columns.map((column) => ({
        id: column.id,
        width: column.width,
        sortOrder: column.sortOrder,
        blocks: column.blocks.map((block) => ({
          id: block.id,
          blockTypeId: block.blockTypeId,
          sortOrder: block.sortOrder,
          data: block.data ?? null,
        })),
      })),
    })),
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}
