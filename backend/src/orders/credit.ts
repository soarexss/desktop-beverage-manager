import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export function businessDay() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Sao_Paulo',
  }).format(new Date());
}

export function daysLate(date: Date, today: string) {
  return Math.max(
    0,
    (Date.parse(today) - Date.parse(date.toISOString().slice(0, 10))) /
      86400000,
  );
}

export function schedule(
  total: Prisma.Decimal,
  dates: string[],
  today: string,
) {
  const cents = total.mul(100).toNumber();
  if (!dates.length || dates.length > 24 || cents < dates.length)
    throw new BadRequestException(
      'Cada parcela deve valer pelo menos um centavo',
    );
  return dates.map((day, i) => {
    const dueDate = new Date(day + 'T12:00:00Z');
    if (
      !Number.isFinite(dueDate.getTime()) ||
      dueDate.toISOString().slice(0, 10) !== day ||
      day <= (dates[i - 1] ?? today)
    )
      throw new BadRequestException(
        'Informe vencimentos futuros em ordem crescente',
      );
    return {
      installmentNumber: i + 1,
      installmentCount: dates.length,
      dueDate,
      amount: new Prisma.Decimal(
        Math.floor(cents / dates.length) + Number(i < cents % dates.length),
      ).div(100),
    };
  });
}

export async function creditSummary(
  tx: Prisma.TransactionClient,
  client: { id: string; creditLimit: Prisma.Decimal },
  today: string,
) {
  const rows = await tx.financialTransaction.findMany({
    where: {
      clientId: client.id,
      installmentNumber: { not: null },
      status: { in: ['PENDING', 'OVERDUE'] },
    },
    select: {
      amount: true,
      dueDate: true,
      payments: { select: { amount: true } },
    },
  });
  let used = new Prisma.Decimal(0);
  let overdue = new Prisma.Decimal(0);
  for (const row of rows) {
    const balance = row.payments.reduce(
      (sum, p) => sum.minus(p.amount),
      row.amount,
    );
    used = used.plus(balance);
    if (daysLate(row.dueDate, today)) overdue = overdue.plus(balance);
  }
  return {
    today,
    limit: client.creditLimit,
    used,
    overdue,
    available: Prisma.Decimal.max(0, client.creditLimit.minus(used)),
  };
}
