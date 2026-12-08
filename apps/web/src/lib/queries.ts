'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface StaffMember {
  id: string; full_name: string; discipline: 'PSICOLOGIA' | 'PSIQUIATRIA' | null;
  display_name: string | null; calendar_color: string | null; roles: string[];
}
export interface Room { id: string; name: string; active: boolean }
export interface ServiceType {
  id: string; name: string; discipline: 'PSICOLOGIA' | 'PSIQUIATRIA'; duration_minutes: number;
  is_first_visit: boolean; price_mxn: string | null; active: boolean;
}

export const useStaff = () => useQuery<StaffMember[]>({ queryKey: ['staff'], queryFn: () => api('/staff'), staleTime: 5 * 60_000 });
/** Solo profesionales clínicos (con perfil). */
export const useProfessionals = () => {
  const q = useStaff();
  return { ...q, data: q.data?.filter((s) => s.discipline) };
};
export const useRooms = () => useQuery<Room[]>({ queryKey: ['rooms'], queryFn: () => api('/rooms'), staleTime: 5 * 60_000 });
export const useServiceTypes = () =>
  useQuery<ServiceType[]>({ queryKey: ['service-types'], queryFn: () => api('/service-types'), staleTime: 5 * 60_000 });

export const professionalName = (s?: StaffMember) => s ? (s.display_name ?? s.full_name) : '';
