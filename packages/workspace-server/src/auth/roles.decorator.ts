import 'reflect-metadata';
import type { WorkspaceRole } from '../domain/types.js';

/**
 * Metadata key for storing required roles.
 * Used with the workspace authorization guard.
 */
export const ROLES_METADATA_KEY = 'workspace:roles';

/**
 * Decorator to specify required workspace roles for a gateway handler.
 * Usage: @Roles('OWNER', 'EDITOR')
 */
export function Roles(...roles: WorkspaceRole[]): MethodDecorator {
  return (_target, _propertyKey, descriptor) => {
    Reflect.defineMetadata(ROLES_METADATA_KEY, roles, descriptor.value!);
    return descriptor;
  };
}

/**
 * Retrieve required roles from method metadata.
 */
export function getRequiredRoles(handler: Function): WorkspaceRole[] | undefined {
  return Reflect.getMetadata(ROLES_METADATA_KEY, handler) as WorkspaceRole[] | undefined;
}
