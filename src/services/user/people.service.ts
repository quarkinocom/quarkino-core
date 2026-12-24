import type { PeopleSort, PersonRow } from "../../repositories/user/person-reach.repository.js";
import { NotFoundError } from "../../utils/app-error.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { peopleOf, personOf } from "./person-reach.js";
import {
  summariesForList,
  summariesForPerson,
  type PersonSummaries,
  type SummaryReader,
} from "./person-summary.js";

/**
 * `/admin/people` (#222): the people of the organisation the operator is acting
 * in, the same whoever asks. It is a page of its own beside `/admin/users` and
 * not a narrower answer from it: what it is made of has no field of the account
 * but the name, so none can be shown by one added there.
 */
const view = (row: PersonRow, summaries: PersonSummaries) => ({
  id: row.id,
  firstName: row.firstName,
  lastName: row.lastName,
  email: row.email,
  phone: row.phone,
  firstRelationAt: row.firstAt.toISOString(),
  lastRelationAt: row.lastAt.toISOString(),
  relations: row.relations.map(({ key, firstAt, lastAt }) => ({
    key,
    firstAt: firstAt.toISOString(),
    lastAt: lastAt.toISOString(),
  })),
  summaries,
});

export type PeopleReader = Omit<SummaryReader, "organisationOnly">;

export async function listPeople(
  query: PageRequest & { q?: string; sort?: PeopleSort },
  reader: PeopleReader,
) {
  const page = resolvePage(query);
  const q = query.q?.trim();
  const { rows, total } = await peopleOf(reader.organizationId, {
    ...(q ? { q } : {}),
    sort: query.sort ?? "-lastRelationAt",
    skip: page.skip,
    take: page.take,
  });
  const summaries = await summariesForList(
    rows.map((row) => row.id),
    { ...reader, organisationOnly: true },
  );
  return {
    people: rows.map((row) => view(row, summaries.get(row.id) ?? {})),
    ...pageMeta(total, page),
  };
}

export async function getPerson(userId: string, reader: PeopleReader) {
  const row = await personOf(userId, reader.organizationId);
  if (!row) throw new NotFoundError({ messageKey: "user.not_found" });
  return view(row, await summariesForPerson(userId, { ...reader, organisationOnly: true }));
}
