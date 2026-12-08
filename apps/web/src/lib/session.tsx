'use client';
import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Permission, Role } from '@clinica/permissions';
import { api } from './api';

export interface Me {
  id: string;
  email: string;
  nombre: string;
  clinica: string;
  zonaHoraria: string;
  roles: Role[];
  permisos: Permission[];
  perfilProfesional: { disciplina: 'PSICOLOGIA' | 'PSIQUIATRIA'; nombreVisible: string; color: string } | null;
  mfa: { activada: boolean; verificadaEnEstaSesion: boolean };
  debeCambiarContrasena: boolean;
}

export const useMeQuery = () => useQuery<Me>({ queryKey: ['me'], queryFn: () => api('/auth/me'), retry: false, staleTime: 60_000 });

const SessionContext = createContext<Me | null>(null);
export const SessionProvider = SessionContext.Provider;

/** Usuario actual dentro de las pantallas autenticadas. */
export function useMe(): Me {
  const me = useContext(SessionContext);
  if (!me) throw new Error('useMe fuera de una sesión');
  return me;
}

export function useCan() {
  const me = useMe();
  return (...perms: Permission[]) => perms.some((p) => me.permisos.includes(p));
}

export const isFrontDesk = (me: Me) => me.roles.includes('DIRECCION') || me.roles.includes('RECEPCION');
