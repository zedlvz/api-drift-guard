export interface OrderDto {
  id: number;
  age: string;
  name?: string;
  status: 'active' | 'archived';
  // Same enum set as OpenAPI [viewer, editor, admin], in a different order: must NOT be reported.
  role: 'admin' | 'viewer' | 'editor';
}
