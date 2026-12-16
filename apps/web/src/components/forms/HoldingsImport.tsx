"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Upload, X } from "lucide-react";
import { API_BASE, API_CREDENTIALS } from "@/lib/api-base";
import { cn } from "@/lib/utils";
import type { AssetRow } from "@/components/forms/AssetAllocationForm";
import { HOLDINGS_FILE_ACCEPT, readHoldingsFile } from "@/lib/holdings-file";
import {
  coverageStatus,
  formatDateOnly,
  HoldingsStatementError,
  weightsByValue,
  type CoverageStatus,
  type HoldingsStatementErrorCode,
  type ParsedStatement,
  type PriceCoverage,
} from "@/lib/holdings-statement";

interface HoldingsImportProps {
  /** The optimization window, `YYYY-MM-DD`: coverage is checked over it. */
  startDate: string;
  endDate: string;
  /** Whether loading replaces rows the user already filled in. */
  replacesAssets: boolean;
  onImport: (assets: AssetRow[]) => void;
}

type Loaded = { fileName: string; statement: ParsedStatement };

function generateId() {
  return Math.random().toString(36).slice(2, 9);
}

/**
 * Loads a portfolio from the broker's account statement. Shown only to
 * tenants with `holdingsImportEnabled`.
 *
 * Drop the report, see what it holds and what each position weighs, untick
 * what should stay out, load. A position the price feed cannot price starts
 * unticked: leaving it in would only fail the optimization later.
 */
export function HoldingsImport({ startDate, endDate, replacesAssets, onImport }: HoldingsImportProps) {
  const t = useTranslations("Forms.HoldingsImport");
  const locale = useLocale();
  const inputRef = useRef<HTMLInputElement>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const [error, setError] = useState<HoldingsStatementErrorCode | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [coverage, setCoverage] = useState<Map<string, PriceCoverage> | null>(null);
  const [coverageFailed, setCoverageFailed] = useState(false);
  const [importedCount, setImportedCount] = useState<number | null>(null);
  // The file whose unpriceable rows were already left out, so a re-check after
  // the window changes never re-ticks or re-unticks what the user chose.
  const autoExcludedFor = useRef<string[] | null>(null);

  const symbols = useMemo(
    () => loaded?.statement.holdings.map((holding) => holding.symbol) ?? [],
    [loaded]
  );

  // Coverage over the window the user picked. Re-checked if they change it
  // while the preview is open, since "short" depends on where it starts.
  useEffect(() => {
    if (symbols.length === 0) return;
    const controller = new AbortController();
    setCoverage(null);
    setCoverageFailed(false);

    fetch(`${API_BASE}/historical/coverage`, {
      method: "POST",
      credentials: API_CREDENTIALS,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tickers: symbols, period1: startDate, period2: endDate }),
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { coverage: PriceCoverage[] };
        const bySymbol = new Map(body.coverage.map((entry) => [entry.ticker, entry]));
        setCoverage(bySymbol);
        // Leave out what cannot be priced, once per file.
        if (autoExcludedFor.current !== symbols) {
          autoExcludedFor.current = symbols;
          const unpriced = symbols.filter(
            (symbol) => coverageStatus(bySymbol.get(symbol), startDate) === "unpriced"
          );
          setExcluded((current) => new Set(Array.from(current).concat(unpriced)));
        }
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        console.error("Coverage check failed:", reason);
        setCoverageFailed(true);
      });

    return () => controller.abort();
  }, [symbols, startDate, endDate]);

  const rows = useMemo(() => {
    if (!loaded) return [];
    const included = loaded.statement.holdings.filter((holding) => !excluded.has(holding.symbol));
    const weights = new Map(weightsByValue(included).map((holding) => [holding.symbol, holding.weight]));
    return loaded.statement.holdings.map((holding) => ({
      ...holding,
      included: !excluded.has(holding.symbol),
      weight: weights.get(holding.symbol) ?? null,
      status: coverage ? coverageStatus(coverage.get(holding.symbol), startDate) : ("unknown" as CoverageStatus),
    }));
  }, [loaded, excluded, coverage, startDate]);

  const includedRows = rows.filter((row) => row.included);
  const totalValue = rows.reduce((sum, row) => sum + row.value, 0);
  const includedValue = includedRows.reduce((sum, row) => sum + row.value, 0);

  const money = useMemo(
    () => new Intl.NumberFormat(locale, { style: "currency", currency: "ARS", maximumFractionDigits: 0 }),
    [locale]
  );
  const amount = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }), [locale]);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setIsReading(true);
    setError(null);
    setImportedCount(null);
    try {
      const statement = await readHoldingsFile(file);
      setExcluded(new Set());
      setLoaded({ fileName: file.name, statement });
    } catch (reason) {
      setLoaded(null);
      setError(reason instanceof HoldingsStatementError ? reason.code : "unreadable");
    } finally {
      setIsReading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  function toggle(symbol: string) {
    setExcluded((current) => {
      const next = new Set(current);
      if (next.has(symbol)) next.delete(symbol);
      else next.add(symbol);
      return next;
    });
  }

  function reset() {
    setLoaded(null);
    setExcluded(new Set());
    setCoverage(null);
    setError(null);
  }

  function load() {
    onImport(
      includedRows.map((row) => ({
        id: generateId(),
        ticker: row.symbol,
        allocation: row.weight,
        minWeight: null,
        maxWeight: null,
      }))
    );
    setImportedCount(includedRows.length);
    reset();
  }

  const fileInput = (
    <input
      ref={inputRef}
      type="file"
      accept={HOLDINGS_FILE_ACCEPT}
      className="sr-only"
      tabIndex={-1}
      onChange={(event) => handleFile(event.target.files?.[0])}
    />
  );

  if (!loaded) {
    return (
      <div className="space-y-2">
        {fileInput}
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setIsDragging(false);
            handleFile(event.dataTransfer.files?.[0]);
          }}
          disabled={isReading}
          className={cn(
            "flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isDragging
              ? "border-primary bg-primary/5"
              : "border-input hover:border-foreground/40 hover:bg-muted/40"
          )}
        >
          {isReading ? (
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          ) : (
            <Upload className={cn("h-6 w-6", isDragging ? "text-primary" : "text-muted-foreground")} />
          )}
          <span className="text-sm font-medium">{isReading ? t("reading") : t("dropTitle")}</span>
          <span className="max-w-md text-xs text-muted-foreground">{t("dropHelp")}</span>
        </button>

        {error && (
          <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
            {t(`errors.${error}`)}
          </p>
        )}
        {importedCount !== null && !error && (
          <p role="status" className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {t("imported", { count: importedCount })}
          </p>
        )}
      </div>
    );
  }

  const { cash, notHeld } = loaded.statement;
  const unpricedIncluded = includedRows.filter((row) => row.status === "unpriced");

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-3 dark:border-border/50 dark:bg-card/40 sm:p-4">
      {fileInput}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{loaded.fileName}</p>
            <p className="text-xs text-muted-foreground">
              {t("summary", { count: rows.length, total: money.format(totalValue) })}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={reset}
          aria-label={t("discard")}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground dark:border-border/50">
              <th className="w-8 pb-2 font-normal">
                <span className="sr-only">{t("colInclude")}</span>
              </th>
              <th className="pb-2 font-normal">{t("colAsset")}</th>
              <th className="hidden pb-2 text-right font-normal sm:table-cell">{t("colQuantity")}</th>
              <th className="pb-2 text-right font-normal">{t("colValue")}</th>
              <th className="pb-2 text-right font-normal">{t("colWeight")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.symbol}
                className={cn(
                  "border-b border-border/60 last:border-0 dark:border-border/30",
                  !row.included && "text-muted-foreground"
                )}
              >
                <td className="py-2 align-top">
                  <input
                    type="checkbox"
                    checked={row.included}
                    onChange={() => toggle(row.symbol)}
                    aria-label={t("includeAria", { ticker: row.ticker })}
                    className="mt-0.5 h-4 w-4 rounded border-input"
                  />
                </td>
                <td className="py-2 pr-2 align-top">
                  <div className="font-medium">{row.symbol}</div>
                  <div className="max-w-[14rem] truncate text-xs text-muted-foreground">{row.name}</div>
                  <CoverageNote status={row.status} firstDate={coverage?.get(row.symbol)?.firstDate ?? null} />
                </td>
                <td className="hidden py-2 text-right align-top tabular-nums sm:table-cell">
                  {amount.format(row.quantity)}
                </td>
                <td className="py-2 text-right align-top tabular-nums">{money.format(row.value)}</td>
                <td className="py-2 text-right align-top font-medium tabular-nums">
                  {row.weight === null ? "—" : `${row.weight.toFixed(2)}%`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        {coverage === null && !coverageFailed && (
          <p className="flex items-center gap-1.5">
            <Loader2 className="h-3 w-3 animate-spin" />
            {t("checking")}
          </p>
        )}
        {coverageFailed && <p>{t("checkFailed")}</p>}
        {includedRows.length < rows.length && includedRows.length > 0 && (
          <p>{t("reweighted", { share: ((includedValue / totalValue) * 100).toFixed(1) })}</p>
        )}
        {cash.length > 0 && (
          <p>
            {t("cashExcluded", {
              cash: cash
                .map((line) => `${line.currency} ${amount.format(line.amount)}`)
                .join(" · "),
            })}
          </p>
        )}
        {notHeld.length > 0 && <p>{t("notHeld", { tickers: notHeld.join(", ") })}</p>}
        {unpricedIncluded.length > 0 && (
          <p className="text-amber-600 dark:text-amber-400">
            {t("unpricedIncluded", { tickers: unpricedIncluded.map((row) => row.ticker).join(", ") })}
          </p>
        )}
      </div>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="rounded-md px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
        >
          {t("chooseAnother")}
        </button>
        <button
          type="button"
          onClick={load}
          disabled={includedRows.length === 0}
          className={cn(
            "rounded-md px-4 py-2 text-sm font-semibold transition-all",
            includedRows.length > 0
              ? "bg-primary text-primary-foreground hover:brightness-110"
              : "cursor-not-allowed bg-muted text-muted-foreground"
          )}
        >
          {replacesAssets
            ? t("loadReplacing", { count: includedRows.length })
            : t("load", { count: includedRows.length })}
        </button>
      </div>
    </div>
  );
}

function CoverageNote({ status, firstDate }: { status: CoverageStatus; firstDate: string | null }) {
  const t = useTranslations("Forms.HoldingsImport");
  if (status === "unpriced") {
    return <div className="mt-0.5 text-xs text-destructive">{t("statusUnpriced")}</div>;
  }
  if (status === "short" && firstDate) {
    return (
      <div className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">
        {t("statusShort", { date: formatDateOnly(firstDate) })}
      </div>
    );
  }
  return null;
}
