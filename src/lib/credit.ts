import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api";

type Credit = { today: string; limit: string; available: string; used: string; overdue: string };

export function useCredit(clientId?: string) {
  return useQuery({
    queryKey: ["credit", clientId],
    queryFn: () => apiGet<Credit>(`/orders/credit/${clientId}`),
    enabled: Boolean(clientId),
    refetchInterval: 60000,
  });
}

export function afterDays(day: string, count: number) {
  return new Date(Date.parse(day) + count * 86400000).toISOString().slice(0, 10);
}

export function installmentCents(total: number, count: number, index: number) {
  return Math.floor(total / count) + Number(index < total % count);
}
