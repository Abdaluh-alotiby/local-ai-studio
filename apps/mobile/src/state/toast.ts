import { create } from 'zustand';

export type ToastKind = 'info' | 'success' | 'error';
export interface Toast { id: number; kind: ToastKind; message: string; action?: { label: string; onPress: () => void } }

interface ToastState {
  toasts: Toast[];
  show: (message: string, kind?: ToastKind, action?: Toast['action']) => void;
  dismiss: (id: number) => void;
}

let next = 1;

export const useToast = create<ToastState>((set, get) => ({
  toasts: [],
  show: (message, kind = 'info', action) => {
    const id = next++;
    set({ toasts: [...get().toasts.slice(-2), { id, kind, message, action }] });
    setTimeout(() => get().dismiss(id), action ? 6000 : 3500);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = (message: string, kind?: ToastKind, action?: Toast['action']) =>
  useToast.getState().show(message, kind, action);
