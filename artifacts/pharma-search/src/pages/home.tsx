import React, { useState } from "react";
import {
  useSearchMedications,
  getSearchMedicationsQueryKey,
} from "@workspace/api-client-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Search, Loader2, Pill, ExternalLink } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

export default function Home() {
  const [searchInput, setSearchInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");

  const { data, isLoading } = useSearchMedications(
    { q: submittedQuery },
    {
      query: {
        enabled: !!submittedQuery,
        queryKey: getSearchMedicationsQueryKey({ q: submittedQuery }),
      },
    }
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const query = searchInput.trim();
    if (query) {
      setSubmittedQuery(query);
    }
  };

  const isInitialState = !submittedQuery;
  const hasResults = data && data.results && data.results.length > 0;
  const noResults = data && data.results && data.results.length === 0 && !isLoading;

  return (
    <div className="min-h-screen bg-background flex flex-col font-sans">
      <main
        className={`flex-1 w-full max-w-5xl mx-auto px-4 md:px-6 transition-all duration-500 ease-in-out flex flex-col ${
          isInitialState ? "justify-center" : "py-8"
        }`}
      >
        <div
          className={`flex flex-col items-center w-full transition-all duration-500 ${
            isInitialState ? "max-w-2xl mx-auto mb-20" : "max-w-5xl mb-8"
          }`}
        >
          {isInitialState && (
            <div className="flex flex-col items-center mb-8 text-center animate-in fade-in slide-in-from-bottom-4 duration-700">
              <div className="h-16 w-16 bg-primary/10 rounded-2xl flex items-center justify-center mb-6 shadow-sm border border-primary/20">
                <Pill className="h-8 w-8 text-primary" />
              </div>
              <h1 className="text-4xl md:text-5xl font-bold tracking-tight text-foreground mb-4">
                PharmaSearch
              </h1>
              <p className="text-lg text-muted-foreground max-w-lg mx-auto">
                Compare medication prices instantly across borders. Enter a drug name in Russian or English to get real-time prices from pharmacies.
              </p>
            </div>
          )}

          {!isInitialState && (
            <div className="flex items-center justify-between w-full mb-6">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 bg-primary/10 rounded-xl flex items-center justify-center border border-primary/20">
                  <Pill className="h-5 w-5 text-primary" />
                </div>
                <h1 className="text-xl font-bold tracking-tight text-foreground">
                  PharmaSearch
                </h1>
              </div>
            </div>
          )}

          <div className="w-full">
            <form onSubmit={handleSubmit} className="relative group">
              <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                <Search className="h-5 w-5 text-muted-foreground group-focus-within:text-primary transition-colors" />
              </div>
              <Input
                type="text"
                placeholder="Search for medication (e.g. Paracetamol, Nurofen)..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="pl-12 pr-24 h-14 md:h-16 text-lg rounded-2xl shadow-sm border-muted-foreground/20 focus-visible:ring-primary focus-visible:border-primary transition-all bg-card"
                disabled={isLoading}
              />
              <div className="absolute inset-y-0 right-2 flex items-center">
                <Button
                  type="submit"
                  size="sm"
                  className="h-10 md:h-12 px-6 rounded-xl font-medium"
                  disabled={isLoading || !searchInput.trim()}
                >
                  {isLoading ? (
                    <Loader2 className="h-5 w-5 animate-spin" />
                  ) : (
                    "Search"
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>

        {isLoading && (
          <div className="w-full max-w-md mx-auto mt-12 flex flex-col items-center justify-center text-center animate-in fade-in duration-500">
            <div className="h-16 w-16 bg-muted rounded-full flex items-center justify-center mb-6 relative">
              <div className="absolute inset-0 rounded-full border-4 border-primary/20 border-t-primary animate-spin"></div>
              <Search className="h-6 w-6 text-primary animate-pulse" />
            </div>
            <h3 className="text-lg font-semibold mb-2">Searching pharmacies...</h3>
            <p className="text-muted-foreground text-sm max-w-xs">
              This may take up to 30 seconds as our AI scans multiple international sources for the best prices.
            </p>
          </div>
        )}

        {noResults && (
          <Card className="w-full mt-8 animate-in fade-in slide-in-from-bottom-2 border-dashed">
            <CardContent className="flex flex-col items-center justify-center py-16 text-center">
              <div className="h-12 w-12 rounded-full bg-muted flex items-center justify-center mb-4">
                <Search className="h-6 w-6 text-muted-foreground" />
              </div>
              <h3 className="text-xl font-semibold mb-2 text-foreground">
                No results found
              </h3>
              <p className="text-muted-foreground max-w-md">
                We couldn't find any pricing information for "{submittedQuery}". Try checking the spelling or using the active ingredient name.
              </p>
            </CardContent>
          </Card>
        )}

        {hasResults && !isLoading && (
          <div className="w-full animate-in fade-in slide-in-from-bottom-4 duration-500 space-y-6">
            <div className="flex items-center">
              <h2 className="text-lg font-semibold text-foreground flex items-center gap-2">
                Results for <span className="text-primary">"{submittedQuery}"</span>
              </h2>
            </div>

            <div className="rounded-xl border border-border bg-card shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="bg-muted/30">
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-[30%]">Medication</TableHead>
                      <TableHead>Manufacturer</TableHead>
                      <TableHead>Source</TableHead>
                      <TableHead className="text-right">Price</TableHead>
                      <TableHead className="text-right font-medium">Price (₽)</TableHead>
                      <TableHead className="text-right"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.results.map((result, idx) => (
                      <TableRow key={idx} className="group">
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="font-semibold text-foreground">{result.name}</span>
                            <span className="text-xs text-muted-foreground mt-0.5">{result.inn}</span>
                            <div className="flex items-center gap-2 mt-1">
                              {result.dosage && <Badge variant="secondary" className="text-[10px] px-1.5 py-0 rounded-sm font-normal">{result.dosage}</Badge>}
                              {result.quantity && <Badge variant="outline" className="text-[10px] px-1.5 py-0 rounded-sm font-normal">{result.quantity}</Badge>}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {result.manufacturer || "—"}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="text-lg" title={result.country}>
                              {result.country === "Ukraine" ? "🇺🇦" : result.country === "Egypt" ? "🇪🇬" : result.country === "Turkey" ? "🇹🇷" : result.country === "Germany" ? "🇩🇪" : result.country === "Uzbekistan" ? "🇺🇿" : result.country === "Belarus" ? "🇧🇾" : result.country === "Kazakhstan" ? "🇰🇿" : result.country === "Poland" ? "🇵🇱" : result.country === "India" ? "🇮🇳" : result.country === "Georgia" ? "🇬🇪" : ""}
                            </span>
                            <span className="text-sm">{result.source}</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-right text-sm">
                          <span className="font-mono text-muted-foreground">
                            {result.price_original.toFixed(2)} {result.currency}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="font-mono font-semibold text-foreground whitespace-nowrap">
                            {result.price_rub.toFixed(2)} ₽
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          {result.url && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-primary"
                              asChild
                            >
                              <a href={result.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${result.name} on ${result.source}`}>
                                <ExternalLink className="h-4 w-4" />
                              </a>
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
            
            {data.searched_at && (
              <p className="text-xs text-center text-muted-foreground">
                Last updated: {new Date(data.searched_at).toLocaleString()}
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
