'use strict';

/**
 * Project business logic — api-contract.md §3.
 *
 * Authorization model (the contract specifies `project_members` for RBAC but
 * not the exact rules, so these are stated explicitly):
 *   - read   — any member of the project, or any member of its organization;
 *   - update — project `owner` or `admin`;
 *   - delete — project `owner` only, because deletion cascades queues and jobs.
 */

const prisma = require('../config/db');
const ApiError = require('../utils/ApiError');
const organizationService = require('./organization.service');

/** Project roles from the `ProjectRole` enum (§1). */
const PROJECT_ROLES = Object.freeze({ OWNER: 'owner', ADMIN: 'admin', MEMBER: 'member' });

/** Roles allowed to modify a project. */
const ROLES_THAT_CAN_UPDATE = [PROJECT_ROLES.OWNER, PROJECT_ROLES.ADMIN];

/** Project fields returned to clients. */
const PROJECT_SELECT = Object.freeze({
  id: true,
  organizationId: true,
  name: true,
  description: true,
  createdAt: true,
  updatedAt: true
});

/**
 * Creates a project and its owner membership in one transaction, so a project
 * can never exist without an owner.
 *
 * @param {string} userId - Creator, recorded as the project `owner`.
 * @param {string} organizationId - Organization the project belongs to.
 * @param {{name: string, description?: string}} input - Project input.
 * @returns {Promise<object>} The created project.
 * @throws {ApiError} 404 when the organization is not one the user belongs to.
 */
async function createProject(userId, organizationId, { name, description }) {
  await organizationService.assertMembership(userId, organizationId);

  return prisma.$transaction(async (tx) => {
    const project = await tx.project.create({
      data: { organizationId, name, description: description ?? null },
      select: PROJECT_SELECT
    });

    await tx.projectMember.create({
      data: { projectId: project.id, userId, role: PROJECT_ROLES.OWNER }
    });

    return project;
  });
}

/**
 * Lists the projects of one organization, paginated.
 *
 * @param {string} userId - The requesting user, who must belong to the org.
 * @param {string} organizationId - Organization to list.
 * @param {{skip: number, take: number, orderBy: object}} options - Pagination and sort.
 * @returns {Promise<{projects: object[], total: number}>} Page of projects and the total count.
 * @throws {ApiError} 404 when the organization is not one the user belongs to.
 */
async function listProjectsForOrganization(userId, organizationId, { skip, take, orderBy }) {
  await organizationService.assertMembership(userId, organizationId);

  const [projects, total] = await Promise.all([
    prisma.project.findMany({ where: { organizationId }, select: PROJECT_SELECT, skip, take, orderBy }),
    prisma.project.count({ where: { organizationId } })
  ]);

  return { projects, total };
}

/**
 * Loads a project together with the requesting user's access to it.
 *
 * @param {string} userId - The requesting user.
 * @param {string} projectId - Project being accessed.
 * @returns {Promise<{project: object, role: string|null}>} The project and the
 *   user's project role (`null` when access comes from org membership alone).
 * @throws {ApiError} 404 when the project does not exist or the user cannot see it.
 */
async function getProjectWithAccess(userId, projectId) {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: PROJECT_SELECT });

  if (!project) {
    throw ApiError.notFound('Project not found');
  }

  const membership = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { role: true }
  });

  if (membership) {
    return { project, role: membership.role };
  }

  // Not a project member: fall back to organization membership for read access.
  // `assertMembership` throws 404, which is the right answer for an outsider too.
  await organizationService.assertMembership(userId, project.organizationId).catch(() => {
    throw ApiError.notFound('Project not found');
  });

  return { project, role: null };
}

/**
 * Authorization check for anything that writes inside a project (queues, and
 * later jobs): the requesting user must have a `project_members` row. Being a
 * member of the owning organization grants reads, never writes.
 *
 * @param {string} userId - The requesting user.
 * @param {string} projectId - Project being written to.
 * @returns {Promise<string>} The user's project role.
 * @throws {ApiError} 404 when the project is invisible, 403 when the user can
 *   see it through the organization but is not a member of the project itself.
 */
async function assertProjectMembership(userId, projectId) {
  const { role } = await getProjectWithAccess(userId, projectId);

  if (!role) {
    throw ApiError.forbidden('You must be a member of this project');
  }

  return role;
}

/**
 * Reads a single project.
 *
 * @param {string} userId - The requesting user.
 * @param {string} projectId - Project to read.
 * @returns {Promise<object>} The project, annotated with the user's role.
 * @throws {ApiError} 404 when the project is not visible to the user.
 */
async function getProjectById(userId, projectId) {
  const { project, role } = await getProjectWithAccess(userId, projectId);
  return { ...project, role };
}

/**
 * Updates a project's name and/or description.
 *
 * @param {string} userId - The requesting user.
 * @param {string} projectId - Project to update.
 * @param {{name?: string, description?: string}} changes - Fields to change.
 * @returns {Promise<object>} The updated project.
 * @throws {ApiError} 404 when not visible, 403 when the user is not owner/admin.
 */
async function updateProject(userId, projectId, changes) {
  const { role } = await getProjectWithAccess(userId, projectId);

  if (!ROLES_THAT_CAN_UPDATE.includes(role)) {
    throw ApiError.forbidden('Only a project owner or admin can update it');
  }

  return prisma.project.update({ where: { id: projectId }, data: changes, select: PROJECT_SELECT });
}

/**
 * Deletes a project. Queues, jobs, executions and logs cascade with it (§1).
 *
 * @param {string} userId - The requesting user.
 * @param {string} projectId - Project to delete.
 * @returns {Promise<void>} Resolves once deleted.
 * @throws {ApiError} 404 when not visible, 403 when the user is not the owner.
 */
async function deleteProject(userId, projectId) {
  const { role } = await getProjectWithAccess(userId, projectId);

  if (role !== PROJECT_ROLES.OWNER) {
    throw ApiError.forbidden('Only the project owner can delete it');
  }

  await prisma.project.delete({ where: { id: projectId } });
}

module.exports = {
  createProject,
  listProjectsForOrganization,
  getProjectById,
  updateProject,
  deleteProject,
  getProjectWithAccess,
  assertProjectMembership,
  PROJECT_ROLES,
  PROJECT_SELECT
};
