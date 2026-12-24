import type { FastifyReply, FastifyRequest } from "fastify";
import type { PeopleSort } from "../../repositories/user/person-reach.repository.js";
import { getPerson, listPeople, type PeopleReader } from "../../services/user/people.service.js";
import type { PageRequest } from "../../utils/pagination.js";

/** The acting organisation's reader, whoever they are: `/admin/people` (#222). */
function readerOf(request: FastifyRequest): PeopleReader {
  const admin = request.adminUser!;
  return { organizationId: admin.organization.id, grants: admin.grants, logger: request.log };
}

export async function getPeople(
  request: FastifyRequest<{ Querystring: PageRequest & { q?: string; sort?: PeopleSort } }>,
  reply: FastifyReply,
) {
  const people = await listPeople(request.query, readerOf(request));
  return reply.header("cache-control", "private, no-store").send(people);
}

export async function getOnePerson(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const person = await getPerson(request.params.id, readerOf(request));
  return reply.header("cache-control", "private, no-store").send({ person });
}
