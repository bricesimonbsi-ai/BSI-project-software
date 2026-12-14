import { useEffect, useMemo, useState } from "react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  GripVertical,
  Pencil,
  Stamp,
  Syringe,
  IdCard,
  Plus,
  ChevronRight,
  ArrowDownRight,
  Trash2,
  CalendarDays,
  BedDouble,
  Sparkles,
  CloudSun,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useEtapes, useReorderEtapes, useDeleteEtape } from "@/features/voyages/use-etapes";
import {
  useVoyageSousEtapes,
  useReorderSousEtapes,
  useUpdateSousEtape,
  useDeleteSousEtape,
} from "@/features/voyages/use-sous-etapes";
import {
  buildFlatRows,
  groupByCountry,
  cascadeDatesFrom,
  buildReorderUpdates,
  recomputeDistances,
  getPlannedMonthRangePct,
  estimateCo2Kg,
  CLIMATE_COLOR_CLASS,
  MONTH_LABELS,
  type FlatRow,
  type CountryGroup,
} from "@/features/voyages/itinerary/itinerary-model";
import { MapView } from "@/features/voyages/itinerary/map-view";
import { CountryFlag } from "@/features/voyages/itinerary/location-pickers";
import { CarbonDashboard } from "@/features/voyages/itinerary/carbon-dashboard";
import { ItineraryExportButton, ItineraryImportButton, ItineraryTemplateButton } from "@/features/voyages/itinerary/itinerary-csv-controls";
import { EtapeDialog } from "@/features/voyages/etape-dialog";
import { SousEtapeDialog } from "@/features/voyages/sous-etape-dialog";
import { useJournalPosts, journalPhotoUrl } from "@/features/voyages/journal/use-journal";
import { useCityPhoto } from "@/features/voyages/itinerary/city-photo";
import { estimateClimateByMonth } from "@/features/voyages/itinerary/climate-suggest";
import { toast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn, formatDate } from "@/lib/utils";
import type { TravelStyle, VoyageSousEtape } from "@/types/database";

type Tab = "climat" | "dates" | "carte" | "carbone";

/** Palette cyclique de couleurs par pays, pour distinguer visuellement chaque bandeau (façon maquette). */
const COUNTRY_COLOR_CLASSES = [
  "bg-emerald-500/10 border-l-4 border-l-emerald-500",
  "bg-amber-500/10 border-l-4 border-l-amber-500",
  "bg-rose-500/10 border-l-4 border-l-rose-500",
  "bg-sky-500/10 border-l-4 border-l-sky-500",
  "bg-violet-500/10 border-l-4 border-l-violet-500",
  "bg-orange-500/10 border-l-4 border-l-orange-500",
];

/** Même emoji que la bibliothèque d'icônes partagée (EMOJI_CATEGORIES, catégorie "voyages") —
 * pour que le pictogramme de mode de transport dans l'itinéraire soit visuellement cohérent avec
 * le reste de l'application plutôt qu'une icône de trait différente. */
function transportEmoji(mode: string | null): string | null {
  if (!mode) return null;
  const m = mode.toLowerCase();
  if (m.includes("avion")) return "✈️";
  if (m.includes("train")) return "🚆";
  if (m.includes("bus")) return "🚌";
  if (m.includes("taxi") || m.includes("vtc")) return "🚕";
  if (m.includes("voiture")) return "🚗";
  if (m.includes("ferry") || m.includes("bateau")) return "⛴️";
  return "🧭";
}

export function ItineraryView({
  voyageId,
  referenceCurrency,
  projectId,
  travelStyle,
  travelerCount,
  lodgingCount,
}: {
  voyageId: string;
  referenceCurrency: string;
  projectId: string;
  /** Nécessaires pour préremplir les estimations de dépenses prévisionnelles (logement,
   * nourriture, transport, visa) dans les dialogues d'édition pays/ville. */
  travelStyle: TravelStyle;
  travelerCount: number;
  lodgingCount: number;
}) {
  const [tab, setTab] = useState<Tab>("dates");
  const [creatingCountryAt, setCreatingCountryAt] = useState<number | null>(null);
  const [suggestingAllClimate, setSuggestingAllClimate] = useState(false);
  const { data: etapes } = useEtapes(voyageId);
  const { data: allSousEtapes } = useVoyageSousEtapes(voyageId);
  const reorderEtapes = useReorderEtapes(voyageId);
  const updateAnySousEtape = useUpdateSousEtape(voyageId);
  const countrySensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } })
  );

  // Réutilise les photos déjà publiées dans le Journal de voyage pour cette ville (même logique
  // que la vue Carte, cf. map-view.tsx) — une vraie photo du voyageur plutôt qu'un stock générique
  // quand elle existe, calculée une seule fois ici plutôt qu'une requête par carte.
  const { data: journalPosts } = useJournalPosts(voyageId);
  const photoBySousEtape = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of journalPosts ?? []) {
      if (!p.sous_etape_id || map.has(p.sous_etape_id)) continue;
      const photo = p.voyage_journal_photos[0];
      if (photo) map.set(p.sous_etape_id, journalPhotoUrl(photo.storage_path));
    }
    return map;
  }, [journalPosts]);

  const sousEtapesByEtape = useMemo(() => {
    const map = new Map<string, VoyageSousEtape[]>();
    for (const se of allSousEtapes ?? []) {
      const list = map.get(se.etape_id) ?? [];
      list.push(se);
      map.set(se.etape_id, list);
    }
    return map;
  }, [allSousEtapes]);

  const flat = useMemo(() => buildFlatRows(etapes ?? [], sousEtapesByEtape), [etapes, sousEtapesByEtape]);
  const groups = useMemo(() => groupByCountry(etapes ?? [], flat), [etapes, flat]);

  /**
   * Auto-guérison : à chaque changement de données (édition, ajout, suppression, glisser-déposer),
   * recalcule les distances GPS de toute la séquence et corrige en base celles qui divergent —
   * y compris les valeurs historiques erronées saisies avant la correction du bug d'inversion
   * origine/destination. Converge naturellement (les mutations n'écrivent que ce qui diverge).
   */
  useEffect(() => {
    if (flat.length < 2) return;
    const byId = new Map(flat.map((r) => [r.sousEtape.id, r.sousEtape.distance_km]));
    for (const update of recomputeDistances(flat)) {
      const current = byId.get(update.id);
      if (current == null || Math.abs(current - update.distance_km) > 0.05) {
        updateAnySousEtape.mutate(update);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flat]);

  /**
   * Auto-guérison des dates : la seule date librement modifiable est celle de la toute
   * première ville de l'itinéraire (l'ancre) ; tout le reste doit être une simple cascade
   * (début de la ville N = fin de la ville N-1), y compris au changement de pays, pour
   * qu'il n'y ait jamais de chevauchement NI de trou dans le calendrier. Comme le dialogue
   * d'édition permet historiquement de saisir des dates libres sur n'importe quelle ville
   * (ce qui casse cette continuité), on recalcule systématiquement toute la séquence à partir
   * de l'ancre et des nuits de chacune, et on corrige en base ce qui diverge.
   */
  useEffect(() => {
    if (flat.length === 0) return;
    const anchorId = flat[0].sousEtape.id;
    const updates = cascadeDatesFrom(flat, anchorId, {});
    for (const update of updates) {
      const row = flat.find((r) => r.sousEtape.id === update.id)?.sousEtape;
      if (!row) continue;
      if (row.start_date !== update.start_date || row.end_date !== update.end_date) {
        updateAnySousEtape.mutate({ id: update.id, start_date: update.start_date, end_date: update.end_date, duration_days: update.duration_days });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flat]);

  function handleCountryDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = groups.map((g) => g.etape.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = [...ids];
    const [moved] = reordered.splice(oldIndex, 1);
    reordered.splice(newIndex, 0, moved);
    reorderEtapes.mutate(reordered);

    // Reconstruit la séquence globale dans le nouvel ordre et relance la cascade de dates :
    // la toute première date de l'itinéraire (l'ancre) ne bouge jamais, tout le reste se recalcule.
    const groupById = new Map(groups.map((g) => [g.etape.id, g]));
    const newFlat = reordered.flatMap((id) => groupById.get(id)?.rows ?? []);
    const anchor = flat.find((r) => r.globalIndex === 1)?.sousEtape.start_date ?? undefined;
    for (const u of buildReorderUpdates(newFlat, anchor)) {
      updateAnySousEtape.mutate(u);
    }
  }

  /**
   * Remplit le climat de toutes les villes d'un coup (historique météo réel via Open-Meteo,
   * gratuit, sans clé — même source que le bouton par ville dans SousEtapeDialog) : un import CSV
   * ne porte pas de données climatiques, donc chaque ville importée retombe sur le repli "favorable
   * toute l'année" (tableau climatique uniforme, peu utile) tant qu'elle n'a pas été ouverte
   * manuellement une à une. Par lots de 5 en parallèle pour rester raisonnable sur une API gratuite
   * sans clé, sans bloquer tout le lot si une ville échoue (coordonnées manquantes, etc.).
   */
  async function handleSuggestAllClimate() {
    const targets = flat.filter((r) => r.sousEtape.latitude != null && r.sousEtape.longitude != null);
    if (targets.length === 0) return;
    setSuggestingAllClimate(true);
    let success = 0;
    let failed = 0;
    const BATCH = 5;
    try {
      for (let i = 0; i < targets.length; i += BATCH) {
        const batch = targets.slice(i, i + BATCH);
        await Promise.all(
          batch.map(async (row) => {
            try {
              const ratings = await estimateClimateByMonth(row.sousEtape.latitude as number, row.sousEtape.longitude as number);
              await updateAnySousEtape.mutateAsync({ id: row.sousEtape.id, climate_by_month: ratings });
              success++;
            } catch {
              failed++;
            }
          })
        );
        // Petite pause entre les lots : sur un itinéraire avec beaucoup de villes (import CSV),
        // des lots de 5 requêtes tirés sans attendre peuvent déclencher le rate-limit de l'API
        // gratuite d'Open-Meteo (429), faisant échouer les lots suivants en cascade.
        if (i + BATCH < targets.length) await new Promise((resolve) => setTimeout(resolve, 400));
      }
    } finally {
      setSuggestingAllClimate(false);
      toast({
        title: "Climat suggéré",
        description: `${success} ville${success > 1 ? "s" : ""} mise${success > 1 ? "s" : ""} à jour${failed > 0 ? `, ${failed} échec${failed > 1 ? "s" : ""}` : ""}.`,
        variant: failed > 0 && success === 0 ? "destructive" : undefined,
      });
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="min-w-0">
          <TabsList>
            <TabsTrigger value="climat">Tableau climatique</TabsTrigger>
            <TabsTrigger value="dates">Mode dates</TabsTrigger>
            <TabsTrigger value="carte">Carte</TabsTrigger>
            <TabsTrigger value="carbone">Bilan carbone</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex flex-wrap items-center gap-2">
          <ItineraryExportButton flat={flat} />
          <ItineraryImportButton voyageId={voyageId} />
          <ItineraryTemplateButton />
          {tab === "climat" && flat.length > 0 && (
            <Button size="sm" variant="outline" onClick={handleSuggestAllClimate} disabled={suggestingAllClimate}>
              {suggestingAllClimate ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CloudSun className="mr-1.5 h-4 w-4" />}
              Suggérer le climat (toutes les villes)
            </Button>
          )}
          {(tab === "climat" || tab === "dates") && (
            <Button
              size="sm"
              onClick={() => setCreatingCountryAt(groups.length > 0 ? groups[groups.length - 1].etape.order_index + 1 : 0)}
            >
              <Plus className="mr-1.5 h-4 w-4" /> Nouveau pays
            </Button>
          )}
        </div>
      </div>

      <EtapeDialog
        voyageId={voyageId}
        nextOrder={0}
        trigger={null}
        open={creatingCountryAt !== null}
        onOpenChange={(o) => !o && setCreatingCountryAt(null)}
        insertAtIndex={creatingCountryAt ?? 0}
      />

      {tab === "carte" && <MapView groups={groups} flat={flat} voyageId={voyageId} />}
      {tab === "carbone" && <CarbonDashboard groups={groups} />}

      {tab === "dates" && (
        <div className="space-y-3">
          {flat.length === 0 && groups.length === 0 && (
            <button
              type="button"
              onClick={() => setCreatingCountryAt(0)}
              className="w-full rounded-md border border-dashed border-border py-3 text-sm text-muted-foreground hover:text-foreground"
            >
              + Ajouter un pays
            </button>
          )}
          <DndContext sensors={countrySensors} collisionDetection={closestCenter} onDragEnd={handleCountryDragEnd}>
            <SortableContext items={groups.map((g) => g.etape.id)} strategy={verticalListSortingStrategy}>
              {groups.map((group, colorIndex) => (
                <CountryCardMobile
                  key={group.etape.id}
                  group={group}
                  tab={tab}
                  colorIndex={colorIndex}
                  photoBySousEtape={photoBySousEtape}
                  projectId={projectId}
                  onInsertCountryAfter={() => setCreatingCountryAt(group.etape.order_index + 1)}
                  allFlat={flat}
                  travelStyle={travelStyle}
                  travelerCount={travelerCount}
                  lodgingCount={lodgingCount}
                  referenceCurrency={referenceCurrency}
                />
              ))}
            </SortableContext>
          </DndContext>
          {flat.length > 0 && (
            <div className="flex items-center justify-between rounded-md border border-border bg-muted/50 px-3 py-2.5 text-sm font-bold">
              <span>{flat.length} étapes</span>
              <span>{flat.reduce((sum, r) => sum + (r.sousEtape.duration_days ?? 0), 0)} nuits</span>
            </div>
          )}
        </div>
      )}

      {tab === "climat" && (
        <div className="space-y-3 sm:hidden">
          {flat.length === 0 && groups.length === 0 && (
            <button
              type="button"
              onClick={() => setCreatingCountryAt(0)}
              className="w-full rounded-md border border-dashed border-border py-3 text-sm text-muted-foreground hover:text-foreground"
            >
              + Ajouter un pays
            </button>
          )}
          <DndContext sensors={countrySensors} collisionDetection={closestCenter} onDragEnd={handleCountryDragEnd}>
            <SortableContext items={groups.map((g) => g.etape.id)} strategy={verticalListSortingStrategy}>
              {groups.map((group, colorIndex) => (
                <CountryCardMobile
                  key={group.etape.id}
                  group={group}
                  tab={tab}
                  colorIndex={colorIndex}
                  photoBySousEtape={photoBySousEtape}
                  projectId={projectId}
                  onInsertCountryAfter={() => setCreatingCountryAt(group.etape.order_index + 1)}
                  allFlat={flat}
                  travelStyle={travelStyle}
                  travelerCount={travelerCount}
                  lodgingCount={lodgingCount}
                  referenceCurrency={referenceCurrency}
                />
              ))}
            </SortableContext>
          </DndContext>
        </div>
      )}

      {tab === "climat" && (
        <div className="relative hidden overflow-x-auto rounded-md border border-border pl-9 sm:block">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="w-14 px-3 py-3 text-center">Étape</th>
                <th className="px-3 py-3">Destination</th>
                <th className="px-3 py-3">Climat</th>
                <th className="w-10 px-2 py-3"></th>
              </tr>
              <tr className="border-b border-border">
                <td colSpan={2}></td>
                <td className="px-3 py-2">
                  <div className="flex">
                    {MONTH_LABELS.map((m, i) => (
                      <span key={i} className="flex-1 text-center text-[0.7rem] font-semibold text-muted-foreground">
                        {m}
                      </span>
                    ))}
                  </div>
                </td>
                <td></td>
              </tr>
            </thead>
            <tbody>
              <AddButton onClick={() => setCreatingCountryAt(0)} colSpan={4} />
              <DndContext sensors={countrySensors} collisionDetection={closestCenter} onDragEnd={handleCountryDragEnd}>
                <SortableContext items={groups.map((g) => g.etape.id)} strategy={verticalListSortingStrategy}>
                  {groups.map((group, colorIndex) => (
                    <CountryBlock
                      key={group.etape.id}
                      group={group}
                      tab={tab}
                      referenceCurrency={referenceCurrency}
                      projectId={projectId}
                      onInsertCountryAfter={() => setCreatingCountryAt(group.etape.order_index + 1)}
                      allFlat={flat}
                      colorIndex={colorIndex}
                      travelStyle={travelStyle}
                      travelerCount={travelerCount}
                      lodgingCount={lodgingCount}
                    />
                  ))}
                </SortableContext>
              </DndContext>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function AddButton({ onClick, colSpan }: { onClick: () => void; colSpan: number }) {
  return (
    <tr className="h-0 leading-none">
      <td className="relative h-2 w-10 p-0">
        <button
          onClick={onClick}
          title="Ajouter un pays ici"
          className="absolute -left-8 top-1/2 z-10 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full border border-dashed border-violet-400 bg-card text-xs font-bold text-violet-500 opacity-60 hover:opacity-100 hover:border-solid hover:bg-violet-500 hover:text-white"
        >
          +
        </button>
      </td>
      <td colSpan={colSpan - 1} className="p-0"></td>
    </tr>
  );
}

function CountryBlock({
  group,
  tab,
  referenceCurrency,
  projectId,
  onInsertCountryAfter,
  allFlat,
  colorIndex,
  travelStyle,
  travelerCount,
  lodgingCount,
}: {
  group: CountryGroup;
  tab: Tab;
  referenceCurrency: string;
  projectId: string;
  onInsertCountryAfter: () => void;
  allFlat: FlatRow[];
  colorIndex: number;
  travelStyle: TravelStyle;
  travelerCount: number;
  lodgingCount: number;
}) {
  const [creatingCityAt, setCreatingCityAt] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const reorderCities = useReorderSousEtapes(group.etape.id);
  const updateSousEtapeForReorder = useUpdateSousEtape(group.etape.id);
  const deleteEtape = useDeleteEtape(group.etape.voyage_id);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } })
  );
  const {
    attributes: countryAttributes,
    listeners: countryListeners,
    setNodeRef: setCountryNodeRef,
    transform: countryTransform,
    transition: countryTransition,
    isDragging: isCountryDragging,
  } = useSortable({ id: group.etape.id });
  const countryStyle = {
    transform: CSS.Transform.toString(countryTransform),
    transition: countryTransition,
  };

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = group.rows.map((r) => r.sousEtape.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = [...ids];
    const [moved] = reordered.splice(oldIndex, 1);
    reordered.splice(newIndex, 0, moved);
    reorderCities.mutate(reordered);

    // Reconstruit la séquence globale avec ce pays réordonné et relance la cascade de dates :
    // la toute première date de l'itinéraire (l'ancre) ne bouge jamais, tout le reste se recalcule.
    const idsInGroup = new Set(ids);
    const newFlat: FlatRow[] = [];
    let inserted = false;
    for (const r of allFlat) {
      if (idsInGroup.has(r.sousEtape.id)) {
        if (!inserted) {
          for (const id of reordered) {
            const match = group.rows.find((gr) => gr.sousEtape.id === id);
            if (match) newFlat.push(match);
          }
          inserted = true;
        }
      } else {
        newFlat.push(r);
      }
    }
    const anchor = allFlat.find((r) => r.globalIndex === 1)?.sousEtape.start_date ?? undefined;
    for (const u of buildReorderUpdates(newFlat, anchor)) {
      updateSousEtapeForReorder.mutate(u);
    }
  }

  const colSpan = tab === "dates" ? 6 : 4;

  function handleDeleteCountry() {
    if (!window.confirm(`Supprimer le pays "${group.etape.country_region}" et toutes ses villes ? Cette action est irréversible.`)) return;
    deleteEtape.mutate(group.etape.id);
  }

  return (
    <>
      <tr
        ref={setCountryNodeRef}
        style={countryStyle}
        className={cn(
          "group/country border-b border-border font-semibold",
          COUNTRY_COLOR_CLASSES[colorIndex % COUNTRY_COLOR_CLASSES.length],
          isCountryDragging && "opacity-50"
        )}
      >
        <td className="w-16 whitespace-nowrap px-1 py-3 text-center">
          <div className="flex items-center justify-center gap-1">
            <button
              {...countryAttributes}
              {...countryListeners}
              className="touch-none cursor-grab text-muted-foreground opacity-60 sm:opacity-0 sm:group-hover/country:opacity-60"
              title="Glisser pour réordonner le pays"
            >
              <GripVertical className="h-3.5 w-3.5" />
            </button>
            <Badge variant="secondary" className="whitespace-nowrap text-xs">
              {group.stepRangeLabel}
            </Badge>
          </div>
        </td>
        <td className="px-3 py-3">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="text-muted-foreground hover:text-foreground"
              title={collapsed ? "Déplier les villes" : "Replier les villes"}
            >
              <ChevronRight className={cn("h-4 w-4 transition-transform", !collapsed && "rotate-90")} />
            </button>
            <CountryFlag name={group.etape.country_region} className="text-base shadow-sm" />
            {group.etape.country_region}
            {group.totalKm > 0 && (
              <span className="text-xs font-normal text-muted-foreground">
                · {Math.round(group.totalKm).toLocaleString("fr-FR")} km
              </span>
            )}
            {group.etape.visa_needed && (
              <Badge className="gap-1 border-blue-500/30 bg-blue-500/15 text-xs text-blue-700 dark:text-blue-300">
                <Stamp className="h-3 w-3" /> Visa
              </Badge>
            )}
            {group.etape.vaccines && (
              <Badge className="gap-1 border-emerald-500/30 bg-emerald-500/15 text-xs text-emerald-700 dark:text-emerald-300">
                <Syringe className="h-3 w-3" /> {group.etape.vaccines}
              </Badge>
            )}
            {group.etape.intl_permit_needed && (
              <Badge className="gap-1 border-violet-500/30 bg-violet-500/15 text-xs text-violet-700 dark:text-violet-300">
                <IdCard className="h-3 w-3" /> Permis intl.
              </Badge>
            )}
            <EtapeDialog
              voyageId={group.etape.voyage_id}
              nextOrder={0}
              existing={group.etape}
              lockCountry={group.rows.length > 0}
              travelStyle={travelStyle}
              travelerCount={travelerCount}
              trigger={<Pencil className="h-3 w-3 cursor-pointer opacity-0 hover:opacity-100 group-hover:opacity-60" />}
            />
          </span>
        </td>
        {tab === "dates" && (
          <>
            <td className="px-3 py-3"></td>
            <td className="px-3 py-3"></td>
            <td className="px-3 py-3 text-sm font-bold">{group.totalNights > 0 ? `${group.totalNights} nuits` : ""}</td>
          </>
        )}
        {tab === "climat" && <td className="px-3 py-3"></td>}
        <td className="px-2 py-3 text-center">
          <button
            type="button"
            onClick={handleDeleteCountry}
            title="Supprimer ce pays"
            className="text-muted-foreground opacity-0 hover:text-destructive group-hover/country:opacity-60 hover:opacity-100"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </td>
      </tr>

      {!collapsed && group.rows.length === 0 && (
        <tr className="border-b border-border">
          <td colSpan={colSpan} className="px-3 py-2 pl-9 text-xs">
            <button type="button" className="text-muted-foreground hover:text-foreground hover:underline" onClick={() => setCreatingCityAt(0)}>
              + Ajouter une ville
            </button>
          </td>
        </tr>
      )}

      {!collapsed && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={group.rows.map((r) => r.sousEtape.id)} strategy={verticalListSortingStrategy}>
            {group.rows.map((row) => (
              <CityRow
                key={row.sousEtape.id}
                row={row}
                tab={tab}
                referenceCurrency={referenceCurrency}
                projectId={projectId}
                etapeId={group.etape.id}
                allFlat={allFlat}
                onInsertAfter={() => setCreatingCityAt(row.sousEtape.order_index + 1)}
                travelStyle={travelStyle}
                travelerCount={travelerCount}
                lodgingCount={lodgingCount}
              />
            ))}
          </SortableContext>
        </DndContext>
      )}

      <SousEtapeDialog
        etapeId={group.etape.id}
        etape={group.etape}
        nextOrder={0}
        trigger={null}
        open={creatingCityAt !== null}
        onOpenChange={(o) => !o && setCreatingCityAt(null)}
        insertAtIndex={creatingCityAt ?? 0}
        previousPoint={
          creatingCityAt !== null && creatingCityAt > 0
            ? (() => {
                const prev = group.rows[creatingCityAt - 1]?.sousEtape;
                return prev?.latitude != null && prev?.longitude != null ? { lat: prev.latitude, lng: prev.longitude } : null;
              })()
            : null
        }
        previousRowId={creatingCityAt !== null && creatingCityAt > 0 ? group.rows[creatingCityAt - 1]?.sousEtape.id : undefined}
        isFirstOverall={colorIndex === 0 && creatingCityAt === 0}
        projectId={projectId}
        referenceCurrency={referenceCurrency}
        travelStyle={travelStyle}
        travelerCount={travelerCount}
        lodgingCount={lodgingCount}
      />

      <AddButtonRow colSpan={colSpan} onClick={onInsertCountryAfter} title="Ajouter un pays ici" />
    </>
  );
}

function AddButtonRow({ colSpan, onClick, title }: { colSpan: number; onClick: () => void; title: string }) {
  return (
    <tr className="h-0 leading-none">
      <td className="relative h-2 w-10 p-0">
        <button
          onClick={onClick}
          title={title}
          className="absolute -left-8 top-1/2 z-10 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full border border-dashed border-violet-400 bg-card text-xs font-bold text-violet-500 opacity-60 hover:opacity-100 hover:border-solid hover:bg-violet-500 hover:text-white"
        >
          +
        </button>
      </td>
      <td colSpan={colSpan - 1} className="p-0"></td>
    </tr>
  );
}

function CityRow({
  row,
  tab,
  referenceCurrency,
  projectId,
  etapeId,
  allFlat,
  onInsertAfter,
  travelStyle,
  travelerCount,
  lodgingCount,
}: {
  row: FlatRow;
  tab: Tab;
  referenceCurrency: string;
  projectId: string;
  etapeId: string;
  allFlat: FlatRow[];
  onInsertAfter: () => void;
  travelStyle: TravelStyle;
  travelerCount: number;
  lodgingCount: number;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.sousEtape.id });
  const updateSousEtape = useUpdateSousEtape(etapeId);
  const deleteSousEtape = useDeleteSousEtape(etapeId);
  const se = row.sousEtape;
  const previousRow = allFlat.find((r) => r.globalIndex === row.globalIndex - 1);
  const previousPoint =
    previousRow?.sousEtape.latitude != null && previousRow?.sousEtape.longitude != null
      ? { lat: previousRow.sousEtape.latitude, lng: previousRow.sousEtape.longitude }
      : null;
  const nextRow = allFlat.find((r) => r.globalIndex === row.globalIndex + 1);
  const nextPoint =
    nextRow?.sousEtape.latitude != null && nextRow?.sousEtape.longitude != null
      ? { lat: nextRow.sousEtape.latitude, lng: nextRow.sousEtape.longitude }
      : null;

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  async function handleNightsChange(delta: number) {
    const newDuration = Math.max(0, (se.duration_days ?? 0) + delta);
    const updates = cascadeDatesFrom(allFlat, se.id, { duration_days: newDuration });
    for (const u of updates) {
      await updateSousEtape.mutateAsync({ id: u.id, start_date: u.start_date, end_date: u.end_date, duration_days: u.duration_days });
    }
  }

  /** Seule la toute première ville de l'itinéraire a une date de début librement éditable :
   * toutes les suivantes sont calculées (= date de fin de la précédente), ce qui rend tout
   * chevauchement de dates entre villes impossible par construction. */
  async function handleFirstStartDateChange(value: string) {
    const updates = cascadeDatesFrom(allFlat, se.id, { start_date: value });
    for (const u of updates) {
      await updateSousEtape.mutateAsync({ id: u.id, start_date: u.start_date, end_date: u.end_date, duration_days: u.duration_days });
    }
  }

  const incomingEmoji = transportEmoji(row.incomingMode);
  const hasIncoming = row.globalIndex > 1 && (row.incomingDistanceKm || row.incomingMode);

  function handleDeleteCity() {
    if (!window.confirm(`Supprimer la ville "${se.city}" ? Cette action est irréversible.`)) return;
    deleteSousEtape.mutate(se.id);
  }

  return (
    <tr ref={setNodeRef} style={style} className={cn("group relative border-b border-border last:border-0", isDragging && "opacity-50")}>
      <td className="relative w-14 px-3 py-2.5 text-center">
        <button
          onClick={onInsertAfter}
          title="Ajouter une ville ici"
          className="absolute -left-4 bottom-0 z-10 flex h-4 w-4 translate-y-1/2 items-center justify-center rounded-full border border-dashed border-muted-foreground bg-card text-[0.65rem] font-bold text-muted-foreground opacity-50 hover:opacity-100 hover:border-solid hover:border-accent hover:bg-accent hover:text-accent-foreground"
        >
          +
        </button>
        <span className="text-xs font-medium text-muted-foreground">{row.globalIndex}</span>
        <button
          {...attributes}
          {...listeners}
          className="ml-1 touch-none cursor-grab text-muted-foreground opacity-60 sm:opacity-0 sm:group-hover:opacity-60"
          title="Glisser pour réordonner"
        >
          <GripVertical className="mx-auto h-3.5 w-3.5" />
        </button>
      </td>
      <td className="relative py-2.5 pl-6 pr-3">
        {hasIncoming && (
          <span
            className="absolute -top-[0.7rem] right-3 z-10 inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-border bg-card px-2 py-0.5 text-[0.65rem] font-medium text-muted-foreground shadow-sm"
            title="Trajet depuis l'étape précédente"
          >
            <ArrowDownRight className="h-3 w-3 text-muted-foreground/70" />
            {incomingEmoji && <span className="text-sm leading-none">{incomingEmoji}</span>}
            {row.incomingDistanceKm ? `${Math.round(row.incomingDistanceKm).toLocaleString("fr-FR")} km` : ""}
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          {se.city}
          <SousEtapeDialog
            etapeId={etapeId}
            etape={row.etape}
            nextOrder={0}
            existing={se}
            previousPoint={previousPoint}
            previousRowId={previousRow?.sousEtape.id}
            nextPoint={nextPoint}
            isFirstOverall={row.globalIndex === 1}
            projectId={projectId}
            referenceCurrency={referenceCurrency}
            travelStyle={travelStyle}
            travelerCount={travelerCount}
            lodgingCount={lodgingCount}
            trigger={<Pencil className="h-3 w-3 cursor-pointer opacity-0 group-hover:opacity-60" />}
          />
        </span>
      </td>
      {tab === "dates" && (
        <>
          <td className="px-3 py-2">
            {row.globalIndex === 1 ? (
              <input
                type="date"
                defaultValue={se.start_date ?? ""}
                onBlur={(e) => e.target.value && handleFirstStartDateChange(e.target.value)}
                className="rounded border border-border bg-background px-1.5 py-0.5 text-xs"
              />
            ) : (
              <span className="text-xs text-muted-foreground" title="Calculée automatiquement (= fin de la ville précédente)">
                {formatDate(se.start_date)}
              </span>
            )}
          </td>
          <td className="px-3 py-2">
            <span className="text-xs text-muted-foreground">{formatDate(se.end_date)}</span>
          </td>
          <td className="px-3 py-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5">
              <button
                onClick={() => handleNightsChange(-1)}
                className="flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-xs font-bold"
              >
                −
              </button>
              <span className="min-w-[3rem] text-center text-xs font-semibold">{se.duration_days ?? 0} nuits</span>
              <button
                onClick={() => handleNightsChange(1)}
                className="flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-xs font-bold"
              >
                +
              </button>
            </span>
          </td>
        </>
      )}

      {tab === "climat" && (
        <td className="min-w-[300px] px-3 py-2">
          <ClimateBand row={row} />
        </td>
      )}
      <td className="px-2 py-2.5 text-center">
        <button
          type="button"
          onClick={handleDeleteCity}
          title="Supprimer cette ville"
          className="text-muted-foreground opacity-0 hover:text-destructive group-hover:opacity-60 hover:opacity-100"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </td>
    </tr>
  );
}

/**
 * Équivalents cartes (empilées verticalement, jamais de défilement horizontal) de CountryBlock/
 * CityRow ci-dessus, affichés uniquement en dessous du point de rupture `sm` — le tableau reste
 * la vue desktop. Même logique de glisser-déposer, insertion, édition et suppression que la
 * version tableau (dnd-kit ne dépend pas d'une structure <table>), juste un rendu en <div>.
 */
function CountryCardMobile({
  group,
  tab,
  colorIndex,
  photoBySousEtape,
  referenceCurrency,
  projectId,
  onInsertCountryAfter,
  allFlat,
  travelStyle,
  travelerCount,
  lodgingCount,
}: {
  group: CountryGroup;
  tab: Tab;
  colorIndex: number;
  photoBySousEtape: Map<string, string>;
  referenceCurrency: string;
  projectId: string;
  onInsertCountryAfter: () => void;
  allFlat: FlatRow[];
  travelStyle: TravelStyle;
  travelerCount: number;
  lodgingCount: number;
}) {
  const [creatingCityAt, setCreatingCityAt] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const reorderCities = useReorderSousEtapes(group.etape.id);
  const updateSousEtapeForReorder = useUpdateSousEtape(group.etape.id);
  const deleteEtape = useDeleteEtape(group.etape.voyage_id);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } })
  );
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: group.etape.id });
  const style = { transform: CSS.Transform.toString(transform), transition };

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = group.rows.map((r) => r.sousEtape.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = [...ids];
    const [moved] = reordered.splice(oldIndex, 1);
    reordered.splice(newIndex, 0, moved);
    reorderCities.mutate(reordered);

    const idsInGroup = new Set(ids);
    const newFlat: FlatRow[] = [];
    let inserted = false;
    for (const r of allFlat) {
      if (idsInGroup.has(r.sousEtape.id)) {
        if (!inserted) {
          for (const id of reordered) {
            const match = group.rows.find((gr) => gr.sousEtape.id === id);
            if (match) newFlat.push(match);
          }
          inserted = true;
        }
      } else {
        newFlat.push(r);
      }
    }
    const anchor = allFlat.find((r) => r.globalIndex === 1)?.sousEtape.start_date ?? undefined;
    for (const u of buildReorderUpdates(newFlat, anchor)) {
      updateSousEtapeForReorder.mutate(u);
    }
  }

  function handleDeleteCountry() {
    if (!window.confirm(`Supprimer le pays "${group.etape.country_region}" et toutes ses villes ? Cette action est irréversible.`)) return;
    deleteEtape.mutate(group.etape.id);
  }

  const hasBadges =
    group.etape.visa_needed ||
    group.etape.vaccines ||
    group.etape.intl_permit_needed ||
    group.totalKm > 0 ||
    (tab === "dates" && group.totalNights > 0);

  return (
    <div ref={setNodeRef} style={style} className={cn("overflow-hidden rounded-lg border border-border", isDragging && "opacity-50")}>
      <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-3 py-2.5">
        <button {...attributes} {...listeners} className="touch-none cursor-grab text-muted-foreground" title="Glisser pour réordonner le pays">
          <GripVertical className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="text-muted-foreground hover:text-foreground"
          title={collapsed ? "Déplier les villes" : "Replier les villes"}
        >
          <ChevronRight className={cn("h-4 w-4 transition-transform", !collapsed && "rotate-90")} />
        </button>
        <CountryFlag name={group.etape.country_region} className="flex-shrink-0 text-base shadow-sm" />
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{group.etape.country_region}</span>
        <Badge variant="secondary" className="flex-shrink-0 whitespace-nowrap text-xs">
          {group.stepRangeLabel}
        </Badge>
        <EtapeDialog
          voyageId={group.etape.voyage_id}
          nextOrder={0}
          existing={group.etape}
          lockCountry={group.rows.length > 0}
          travelStyle={travelStyle}
          travelerCount={travelerCount}
          trigger={<Pencil className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
        />
        <button type="button" onClick={handleDeleteCountry} title="Supprimer ce pays" className="flex-shrink-0 text-muted-foreground hover:text-destructive">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {hasBadges && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
          {group.totalKm > 0 && (
            <span className="text-xs text-muted-foreground">{Math.round(group.totalKm).toLocaleString("fr-FR")} km</span>
          )}
          {tab === "dates" && group.totalNights > 0 && <Badge variant="outline" className="text-xs">{group.totalNights} nuits</Badge>}
          {group.etape.visa_needed && (
            <Badge className="gap-1 border-blue-500/30 bg-blue-500/15 text-xs text-blue-700 dark:text-blue-300">
              <Stamp className="h-3 w-3" /> Visa
            </Badge>
          )}
          {group.etape.vaccines && (
            <Badge className="gap-1 border-emerald-500/30 bg-emerald-500/15 text-xs text-emerald-700 dark:text-emerald-300">
              <Syringe className="h-3 w-3" /> {group.etape.vaccines}
            </Badge>
          )}
          {group.etape.intl_permit_needed && (
            <Badge className="gap-1 border-violet-500/30 bg-violet-500/15 text-xs text-violet-700 dark:text-violet-300">
              <IdCard className="h-3 w-3" /> Permis intl.
            </Badge>
          )}
        </div>
      )}

      {!collapsed && group.rows.length === 0 && (
        <button
          type="button"
          onClick={() => setCreatingCityAt(0)}
          className="w-full px-3 py-2.5 text-left text-xs text-muted-foreground hover:text-foreground"
        >
          + Ajouter une ville
        </button>
      )}

      {!collapsed && group.rows.length > 0 && tab === "dates" && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={group.rows.map((r) => r.sousEtape.id)} strategy={verticalListSortingStrategy}>
            <div className="space-y-3 p-3">
              {group.rows.map((row) => (
                <CityTimelineCard
                  key={row.sousEtape.id}
                  row={row}
                  colorIndex={colorIndex}
                  journalPhotoUrl={photoBySousEtape.get(row.sousEtape.id)}
                  referenceCurrency={referenceCurrency}
                  projectId={projectId}
                  etapeId={group.etape.id}
                  allFlat={allFlat}
                  onInsertAfter={() => setCreatingCityAt(row.sousEtape.order_index + 1)}
                  travelStyle={travelStyle}
                  travelerCount={travelerCount}
                  lodgingCount={lodgingCount}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      {!collapsed && group.rows.length > 0 && tab === "climat" && (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={group.rows.map((r) => r.sousEtape.id)} strategy={verticalListSortingStrategy}>
            <div className="divide-y divide-border">
              {group.rows.map((row) => (
                <CityCardMobile
                  key={row.sousEtape.id}
                  row={row}
                  tab={tab}
                  referenceCurrency={referenceCurrency}
                  projectId={projectId}
                  etapeId={group.etape.id}
                  allFlat={allFlat}
                  onInsertAfter={() => setCreatingCityAt(row.sousEtape.order_index + 1)}
                  travelStyle={travelStyle}
                  travelerCount={travelerCount}
                  lodgingCount={lodgingCount}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      <button
        type="button"
        onClick={onInsertCountryAfter}
        className="w-full border-t border-dashed border-border py-1.5 text-center text-xs text-muted-foreground hover:text-foreground"
      >
        + Nouveau pays ici
      </button>

      <SousEtapeDialog
        etapeId={group.etape.id}
        etape={group.etape}
        nextOrder={0}
        trigger={null}
        open={creatingCityAt !== null}
        onOpenChange={(o) => !o && setCreatingCityAt(null)}
        insertAtIndex={creatingCityAt ?? 0}
        previousPoint={
          creatingCityAt !== null && creatingCityAt > 0
            ? (() => {
                const prev = group.rows[creatingCityAt - 1]?.sousEtape;
                return prev?.latitude != null && prev?.longitude != null ? { lat: prev.latitude, lng: prev.longitude } : null;
              })()
            : null
        }
        previousRowId={creatingCityAt !== null && creatingCityAt > 0 ? group.rows[creatingCityAt - 1]?.sousEtape.id : undefined}
        isFirstOverall={group.etape.order_index === 0 && creatingCityAt === 0}
        projectId={projectId}
        referenceCurrency={referenceCurrency}
        travelStyle={travelStyle}
        travelerCount={travelerCount}
        lodgingCount={lodgingCount}
      />
    </div>
  );
}

/**
 * Carte "timeline" d'une ville (onglet Mode dates, tous écrans) — photo (priorité au Journal de
 * voyage, sinon une source externe via useCityPhoto, dégradé en dernier recours, cf. StepCard dans
 * map-view.tsx qui partage ce même principe), avec un indicateur pays double : le drapeau + nom du
 * pays en médaillon sur la photo (lisible même en défilement rapide, sans avoir à lire le bandeau
 * d'en-tête du pays plus haut) ET une teinte/bordure de couleur reprise de COUNTRY_COLOR_CLASSES
 * (même palette cyclique que le tableau desktop), pour repérer un changement de pays d'un coup
 * d'œil même sans lire le texte. Remplace l'ancienne vue dense CityCardMobile pour cet onglet.
 */
function CityTimelineCard({
  row,
  colorIndex,
  journalPhotoUrl: journalPhoto,
  referenceCurrency,
  projectId,
  etapeId,
  allFlat,
  onInsertAfter,
  travelStyle,
  travelerCount,
  lodgingCount,
}: {
  row: FlatRow;
  colorIndex: number;
  journalPhotoUrl: string | undefined;
  referenceCurrency: string;
  projectId: string;
  etapeId: string;
  allFlat: FlatRow[];
  onInsertAfter: () => void;
  travelStyle: TravelStyle;
  travelerCount: number;
  lodgingCount: number;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.sousEtape.id });
  const updateSousEtape = useUpdateSousEtape(etapeId);
  const deleteSousEtape = useDeleteSousEtape(etapeId);
  const se = row.sousEtape;
  const style = { transform: CSS.Transform.toString(transform), transition };

  const previousRow = allFlat.find((r) => r.globalIndex === row.globalIndex - 1);
  const previousPoint =
    previousRow?.sousEtape.latitude != null && previousRow?.sousEtape.longitude != null
      ? { lat: previousRow.sousEtape.latitude, lng: previousRow.sousEtape.longitude }
      : null;
  const nextRow = allFlat.find((r) => r.globalIndex === row.globalIndex + 1);
  const nextPoint =
    nextRow?.sousEtape.latitude != null && nextRow?.sousEtape.longitude != null
      ? { lat: nextRow.sousEtape.latitude, lng: nextRow.sousEtape.longitude }
      : null;

  const { data: fallbackPhoto } = useCityPhoto(journalPhoto ? null : se.city, row.etape.country_region);
  const rawPhotoUrl = journalPhoto ?? fallbackPhoto ?? undefined;
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [rawPhotoUrl]);
  const photoUrl = imgFailed ? undefined : rawPhotoUrl;

  async function handleNightsChange(delta: number) {
    const newDuration = Math.max(0, (se.duration_days ?? 0) + delta);
    const updates = cascadeDatesFrom(allFlat, se.id, { duration_days: newDuration });
    for (const u of updates) {
      await updateSousEtape.mutateAsync({ id: u.id, start_date: u.start_date, end_date: u.end_date, duration_days: u.duration_days });
    }
  }

  async function handleFirstStartDateChange(value: string) {
    const updates = cascadeDatesFrom(allFlat, se.id, { start_date: value });
    for (const u of updates) {
      await updateSousEtape.mutateAsync({ id: u.id, start_date: u.start_date, end_date: u.end_date, duration_days: u.duration_days });
    }
  }

  function handleDeleteCity() {
    if (!window.confirm(`Supprimer la ville "${se.city}" ? Cette action est irréversible.`)) return;
    deleteSousEtape.mutate(se.id);
  }

  // Connecteur vers l'étape suivante : les champs "incoming*" du FlatRow SUIVANT décrivent le
  // trajet qui y mène depuis CETTE ville (même convention que map-view.tsx/ConnectorCell).
  const nextIncomingEmoji = nextRow ? transportEmoji(nextRow.incomingMode) : null;
  const co2 = nextRow ? estimateCo2Kg(nextRow.incomingDistanceKm, nextRow.incomingMode) : 0;

  return (
    <div ref={setNodeRef} style={style} className={isDragging ? "opacity-50" : undefined}>
      <div className="flex gap-2">
        <div className="flex w-6 flex-shrink-0 flex-col items-center gap-1.5 pt-2">
          <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold text-foreground">
            {row.globalIndex}
          </span>
          <button {...attributes} {...listeners} className="touch-none cursor-grab text-muted-foreground" title="Glisser pour réordonner">
            <GripVertical className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className={cn("flex-1 overflow-hidden rounded-xl border", COUNTRY_COLOR_CLASSES[colorIndex % COUNTRY_COLOR_CLASSES.length])}>
          <div
            className="relative h-28 w-full"
            style={{ background: photoUrl ? undefined : "linear-gradient(135deg, hsl(199 55% 30%), hsl(250 45% 22%))" }}
          >
            {photoUrl && (
              <img src={photoUrl} alt="" onError={() => setImgFailed(true)} className="absolute inset-0 h-full w-full object-cover" />
            )}
            <span className="absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-full bg-black/55 px-2 py-1 text-xs font-semibold text-white backdrop-blur-sm">
              <CountryFlag name={row.etape.country_region} className="flex-shrink-0 shadow-sm" />
              {row.etape.country_region}
            </span>
          </div>

          <div className="space-y-2 bg-card p-3">
            <div className="flex items-center gap-1.5">
              <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{se.city}</h3>
              <SousEtapeDialog
                etapeId={etapeId}
                etape={row.etape}
                nextOrder={0}
                existing={se}
                previousPoint={previousPoint}
                previousRowId={previousRow?.sousEtape.id}
                nextPoint={nextPoint}
                isFirstOverall={row.globalIndex === 1}
                projectId={projectId}
                referenceCurrency={referenceCurrency}
                travelStyle={travelStyle}
                travelerCount={travelerCount}
                lodgingCount={lodgingCount}
                trigger={<Pencil className="h-3.5 w-3.5 flex-shrink-0 cursor-pointer text-muted-foreground" />}
              />
              <button type="button" onClick={handleDeleteCity} title="Supprimer cette ville" className="flex-shrink-0 text-muted-foreground hover:text-destructive">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <CalendarDays className="h-3 w-3 flex-shrink-0" />
                {row.globalIndex === 1 ? (
                  <input
                    type="date"
                    defaultValue={se.start_date ?? ""}
                    onBlur={(e) => e.target.value && handleFirstStartDateChange(e.target.value)}
                    className="rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground"
                  />
                ) : (
                  <span title="Calculée automatiquement (= fin de la ville précédente)">{formatDate(se.start_date)}</span>
                )}
                → {formatDate(se.end_date)}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5">
                <button
                  onClick={() => handleNightsChange(-1)}
                  className="flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-xs font-bold text-foreground"
                >
                  −
                </button>
                <span className="min-w-[3rem] text-center text-xs font-semibold text-foreground">{se.duration_days ?? 0} nuits</span>
                <button
                  onClick={() => handleNightsChange(1)}
                  className="flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-xs font-bold text-foreground"
                >
                  +
                </button>
              </span>
            </div>

            {se.lodging && (
              <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                <BedDouble className="h-3 w-3 flex-shrink-0" /> {se.lodging}
              </p>
            )}
            {se.activities && (
              <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                <Sparkles className="h-3 w-3 flex-shrink-0" /> {se.activities}
              </p>
            )}
          </div>
        </div>
      </div>

      {nextRow && (
        <div className="flex items-center gap-2 py-1.5 pl-8">
          <div className="h-5 w-px bg-border" />
          {(nextIncomingEmoji || nextRow.incomingDistanceKm != null) && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[0.65rem] text-muted-foreground">
              {nextIncomingEmoji && <span className="leading-none">{nextIncomingEmoji}</span>}
              {nextRow.incomingDistanceKm != null && `${Math.round(nextRow.incomingDistanceKm).toLocaleString("fr-FR")} km`}
              {co2 > 0 && <span className="text-emerald-600 dark:text-emerald-400">{co2} kg CO₂</span>}
            </span>
          )}
        </div>
      )}

      <button type="button" onClick={onInsertAfter} className="ml-8 mt-1 text-[0.65rem] text-muted-foreground hover:text-foreground hover:underline">
        + Ajouter une ville ici
      </button>
    </div>
  );
}

function CityCardMobile({
  row,
  tab,
  referenceCurrency,
  projectId,
  etapeId,
  allFlat,
  onInsertAfter,
  travelStyle,
  travelerCount,
  lodgingCount,
}: {
  row: FlatRow;
  tab: Tab;
  referenceCurrency: string;
  projectId: string;
  etapeId: string;
  allFlat: FlatRow[];
  onInsertAfter: () => void;
  travelStyle: TravelStyle;
  travelerCount: number;
  lodgingCount: number;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.sousEtape.id });
  const updateSousEtape = useUpdateSousEtape(etapeId);
  const deleteSousEtape = useDeleteSousEtape(etapeId);
  const se = row.sousEtape;
  const previousRow = allFlat.find((r) => r.globalIndex === row.globalIndex - 1);
  const previousPoint =
    previousRow?.sousEtape.latitude != null && previousRow?.sousEtape.longitude != null
      ? { lat: previousRow.sousEtape.latitude, lng: previousRow.sousEtape.longitude }
      : null;
  const nextRow = allFlat.find((r) => r.globalIndex === row.globalIndex + 1);
  const nextPoint =
    nextRow?.sousEtape.latitude != null && nextRow?.sousEtape.longitude != null
      ? { lat: nextRow.sousEtape.latitude, lng: nextRow.sousEtape.longitude }
      : null;
  const style = { transform: CSS.Transform.toString(transform), transition };

  async function handleNightsChange(delta: number) {
    const newDuration = Math.max(0, (se.duration_days ?? 0) + delta);
    const updates = cascadeDatesFrom(allFlat, se.id, { duration_days: newDuration });
    for (const u of updates) {
      await updateSousEtape.mutateAsync({ id: u.id, start_date: u.start_date, end_date: u.end_date, duration_days: u.duration_days });
    }
  }

  async function handleFirstStartDateChange(value: string) {
    const updates = cascadeDatesFrom(allFlat, se.id, { start_date: value });
    for (const u of updates) {
      await updateSousEtape.mutateAsync({ id: u.id, start_date: u.start_date, end_date: u.end_date, duration_days: u.duration_days });
    }
  }

  const incomingEmoji = transportEmoji(row.incomingMode);
  const hasIncoming = row.globalIndex > 1 && (row.incomingDistanceKm || row.incomingMode);

  function handleDeleteCity() {
    if (!window.confirm(`Supprimer la ville "${se.city}" ? Cette action est irréversible.`)) return;
    deleteSousEtape.mutate(se.id);
  }

  return (
    <div ref={setNodeRef} style={style} className={cn("space-y-2 p-3", isDragging && "opacity-50")}>
      {hasIncoming && (
        <p className="flex items-center gap-1 text-[0.7rem] text-muted-foreground">
          <ArrowDownRight className="h-3 w-3 text-muted-foreground/70" />
          {incomingEmoji && <span className="text-sm leading-none">{incomingEmoji}</span>}
          {row.incomingDistanceKm ? `${Math.round(row.incomingDistanceKm).toLocaleString("fr-FR")} km depuis l'étape précédente` : "depuis l'étape précédente"}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button {...attributes} {...listeners} className="touch-none cursor-grab text-muted-foreground" title="Glisser pour réordonner">
          <GripVertical className="h-3.5 w-3.5" />
        </button>
        <span className="flex-shrink-0 text-xs font-medium text-muted-foreground">{row.globalIndex}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{se.city}</span>
        <SousEtapeDialog
          etapeId={etapeId}
          etape={row.etape}
          nextOrder={0}
          existing={se}
          previousPoint={previousPoint}
          previousRowId={previousRow?.sousEtape.id}
          nextPoint={nextPoint}
          isFirstOverall={row.globalIndex === 1}
          projectId={projectId}
          referenceCurrency={referenceCurrency}
          travelStyle={travelStyle}
          travelerCount={travelerCount}
          lodgingCount={lodgingCount}
          trigger={<Pencil className="h-3 w-3 flex-shrink-0 cursor-pointer text-muted-foreground" />}
        />
        <button type="button" onClick={handleDeleteCity} title="Supprimer cette ville" className="flex-shrink-0 text-muted-foreground hover:text-destructive">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {tab === "dates" && (
        <div className="flex flex-wrap items-center gap-3 pl-6 text-xs text-muted-foreground">
          {row.globalIndex === 1 ? (
            <label className="flex items-center gap-1.5">
              Début :
              <input
                type="date"
                defaultValue={se.start_date ?? ""}
                onBlur={(e) => e.target.value && handleFirstStartDateChange(e.target.value)}
                className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground"
              />
            </label>
          ) : (
            <span title="Calculée automatiquement (= fin de la ville précédente)">Du {formatDate(se.start_date)}</span>
          )}
          <span>Au {formatDate(se.end_date)}</span>
          <span className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5">
            <button
              onClick={() => handleNightsChange(-1)}
              className="flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-xs font-bold text-foreground"
            >
              −
            </button>
            <span className="min-w-[3rem] text-center text-xs font-semibold text-foreground">{se.duration_days ?? 0} nuits</span>
            <button
              onClick={() => handleNightsChange(1)}
              className="flex h-4 w-4 items-center justify-center rounded-full border border-border bg-card text-xs font-bold text-foreground"
            >
              +
            </button>
          </span>
        </div>
      )}

      {tab === "climat" && (
        <div className="pl-6">
          <ClimateBand row={row} />
        </div>
      )}

      <button type="button" onClick={onInsertAfter} className="ml-6 text-[0.65rem] text-muted-foreground hover:text-foreground hover:underline">
        + Ajouter une ville ici
      </button>
    </div>
  );
}

function ClimateBand({ row }: { row: FlatRow }) {
  const ratings = row.sousEtape.climate_by_month ?? row.etape.climate_by_month ?? Array(12).fill("good");
  const plannedRange = getPlannedMonthRangePct(row.sousEtape.start_date, row.sousEtape.duration_days);
  return (
    <div className="relative flex h-7 overflow-hidden rounded-sm">
      {ratings.map((r, i) => (
        <div key={i} className={cn("flex-1", CLIMATE_COLOR_CLASS[r] ?? "bg-muted")} />
      ))}
      {plannedRange && (
        <div
          className="pointer-events-none absolute inset-y-0 rounded-[2px] ring-2 ring-inset ring-black dark:ring-white"
          style={{ left: `${plannedRange.startPct}%`, width: `${plannedRange.endPct - plannedRange.startPct}%` }}
        />
      )}
    </div>
  );
}
