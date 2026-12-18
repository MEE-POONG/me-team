export const projectDiscoveryFields = ['visible', 'readDetails', 'allowRequests'] as const;

export type ProjectDiscovery = Record<typeof projectDiscoveryFields[number], boolean>;

export const defaultProjectDiscovery: ProjectDiscovery = {visible:true,readDetails:true,allowRequests:false};

export function projectDetailsAreVisible(discovery = defaultProjectDiscovery): boolean {
  // Legacy settings could list a project while keeping its details private.
  return discovery.visible && discovery.readDetails;
}

export const projectDiscoveryChangedCode = 'project_discovery_changed';

export type ProjectJoinStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export type ProjectJoinRequest = {id:string;name:string;requestedAt:string};
