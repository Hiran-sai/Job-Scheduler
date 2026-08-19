'use strict';

/**
 * Organization business logic — api-contract.md §3.
 *
 * Membership (`organization_members`) is the access boundary: an organization
 * is only visible to users who belong to it, and its creator is inserted as an
 * `owner` member in the same transaction that creates the row — an org with no
 * members would be invisible to everyone, including the person who made it.
 */

const prisma = require('../config/db');
const ApiError = require('../utils/ApiError');

/** Membership roles, most privileged first. */
const ORG_ROLES = Object.freeze({ OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' });

/** Organization fields returned to clients. */
const ORGANIZATION_SELECT = Object.freeze({ id: true, name: true, createdAt: true });

/**
 * Creates an organization and its first membership atomically.
 *
 * @param {string} userId - Creator, recorded as the `owner` member.
 * @param {{name: string}} input - Organization input.
 * @returns {Promise<object>} The created organization plus the creator's role.
 */
async function createOrganization(userId, { name }) {
  return prisma.$transaction(async (tx) => {
    const organization = await tx.organization.create({
      data: { name },
      select: ORGANIZATION_SELECT
    });

    await tx.organizationMember.create({
      data: { organizationId: organization.id, userId, role: ORG_ROLES.OWNER }
    });

    return { ...organization, role: ORG_ROLES.OWNER };
  });
}

/**
 * Lists the organizations a user belongs to, newest membership first.
 *
 * @param {string} userId - The requesting user.
 * @returns {Promise<object[]>} Organizations, each annotated with the user's role.
 */
async function listOrganizationsForUser(userId) {
  const memberships = await prisma.organizationMember.findMany({
    where: { userId },
    select: { role: true, organization: { select: ORGANIZATION_SELECT } },
    orderBy: { createdAt: 'desc' }
  });

  return memberships.map(({ organization, role }) => ({ ...organization, role }));
}

/**
 * Asserts that a user belongs to an organization, for use by any route scoped
 * to one. Distinguishes "no such org" from "not yours" only to the extent the
 * contract does: an unknown org and an org the user cannot see both read 404,
 * so membership cannot be probed by id.
 *
 * @param {string} userId - The requesting user.
 * @param {string} organizationId - Organization being accessed.
 * @returns {Promise<{role: string}>} The user's membership.
 * @throws {ApiError} 404 when the organization does not exist or is not the user's.
 */
async function assertMembership(userId, organizationId) {
  const membership = await prisma.organizationMember.findUnique({
    where: { organizationId_userId: { organizationId, userId } },
    select: { role: true }
  });

  if (!membership) {
    throw ApiError.notFound('Organization not found');
  }

  return membership;
}

module.exports = {
  createOrganization,
  listOrganizationsForUser,
  assertMembership,
  ORG_ROLES,
  ORGANIZATION_SELECT
};
