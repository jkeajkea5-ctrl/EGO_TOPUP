import { useEffect, useRef, useState, type FormEvent } from "react";
import { Boxes, Upload, X } from "lucide-react";
import { apiFetch } from "../api/client";
import "../styles/package-editor.css";

interface PackageDetails {
  name: string;
  amountLabel: string;
  packageCategory: string;
  priceUsd: number;
  bonusLabel: string;
  sortOrder: number;
  active: boolean;
  iconUrl: string;
  supplierCostCents: number | null;
  supplier: string | null;
}

const catalogOptions = [
  { value: "best-selling", label: "Best Selling" },
  { value: "pass", label: "Pass" },
  { value: "diamonds", label: "Item Package" },
];

export function PackageEditor({ id, onClose, onSaved }: {
  id: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [details, setDetails] = useState<PackageDetails | null>(null);
  const [price, setPrice] = useState("");
  const [displayOrder, setDisplayOrder] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"save" | "upload" | null>(null);
  const path = "/api/admin/packages/" + encodeURIComponent(id);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    apiFetch<PackageDetails>(path, { signal: controller.signal })
      .then((loaded) => {
        if (controller.signal.aborted) return;
        setDetails(loaded);
        setPrice(loaded.priceUsd.toFixed(2));
        setDisplayOrder(String(loaded.sortOrder));
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [path]);

  const update = <K extends keyof PackageDetails>(key: K, value: PackageDetails[K]) => {
    setDetails((current) => current ? { ...current, [key]: value } : current);
  };

  const upload = async (file: File) => {
    setError("");
    setBusy("upload");
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("Package icons must be 5 MB or smaller.");
      const data = new FormData();
      data.append("file", file);
      const image = await apiFetch<{ url: string }>("/api/admin/uploads/package-icon", { method: "POST", body: data });
      update("iconUrl", image.url);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!details || busy) return;
    setError("");
    setBusy("save");
    try {
      const { name, amountLabel, packageCategory, bonusLabel, active, iconUrl } = details;
      await apiFetch(path, {
        method: "PUT",
        body: JSON.stringify({
          name, amountLabel, packageCategory, bonusLabel, active, iconUrl,
          priceUsd: Number(price), sortOrder: Number(displayOrder),
        }),
      });
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const margin = details?.supplierCostCents != null && Number(price) > 0
    ? Math.round(Number(price) * 100) - details.supplierCostCents : null;
  const icon = details?.iconUrl ? <img src={details.iconUrl} alt="" /> : <Boxes size={21} aria-hidden="true" />;

  return (
    <dialog ref={dialog} className="packageEditor" aria-labelledby="package-editor-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <header className="packageEditorHeader">
        <h2 id="package-editor-title">Edit package</h2>
        <button type="button" className="packageEditorClose" aria-label="Close package editor" disabled={Boolean(busy)}
          onClick={onClose}><X size={20} aria-hidden="true" /></button>
      </header>
      {!details ? <p role={error ? "alert" : "status"}>{error || "Loading package…"}</p> : (
        <form onSubmit={save} className="packageEditorForm">
          <div className="packageEditorPreview">
            <span className="packageEditorIcon">{icon}</span>
            <div><strong>{details.name}</strong><p>{details.amountLabel}</p></div>
          </div>
          <div className="packageEditorUpload">
            <div><strong>Package icon</strong><p>JPG, PNG or WebP · up to 5 MB</p></div>
            <label className="packageEditorUploadButton">
              <Upload size={15} aria-hidden="true" /> {busy === "upload" ? "Uploading…" : "Upload image"}
              <input type="file" accept="image/jpeg,image/png,image/webp" disabled={Boolean(busy)}
                aria-label="Upload package icon" onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void upload(file);
                }} />
            </label>
          </div>
          <label>Package name
            <input required maxLength={120} value={details.name} onChange={(e) => update("name", e.target.value)} />
          </label>
          <div className="packageEditorRow">
            <label>Amount
              <input required maxLength={80} value={details.amountLabel} onChange={(e) => update("amountLabel", e.target.value)} />
            </label>
            <label>Storefront category
              <select value={details.packageCategory} onChange={(e) => update("packageCategory", e.target.value)}>
                {!catalogOptions.some((option) => option.value === details.packageCategory) &&
                  <option value={details.packageCategory}>{details.packageCategory}</option>}
                {catalogOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
          </div>
          <div className="packageEditorRow">
            <label>Supplier cost (USD)
              <input readOnly value={details.supplierCostCents === null ? "Unavailable" : (details.supplierCostCents / 100).toFixed(2)} />
              <small>{details.supplier ?? "No supplier mapped"}</small>
            </label>
            <label>Selling price (USD)
              <input type="number" required min="0.01" max="10000" step="0.01" inputMode="decimal"
                value={price} onChange={(e) => setPrice(e.target.value)} />
              {margin !== null && <small className={margin < 0 ? "packageEditorError" : ""}>
                Margin before fees: {(margin / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}
              </small>}
            </label>
          </div>
          <div className="packageEditorRow">
            <label>Custom badge
              <input maxLength={60} value={details.bonusLabel} onChange={(e) => update("bonusLabel", e.target.value)} />
            </label>
            <label>Display order
              <input type="number" required min="0" max="100000" step="1" value={displayOrder}
                onChange={(e) => setDisplayOrder(e.target.value)} />
              <small>0 appears first in its category.</small>
            </label>
          </div>
          <label className="packageEditorActive">
            <input type="checkbox" checked={details.active} onChange={(e) => update("active", e.target.checked)} /> Active
          </label>
          {error && <p role="alert" className="packageEditorError">{error}</p>}
          <footer className="packageEditorActions">
            <button type="button" disabled={Boolean(busy)} onClick={onClose}>Cancel</button>
            <button type="submit" disabled={Boolean(busy)}>{busy === "save" ? "Saving…" : "Save package"}</button>
          </footer>
        </form>
      )}
    </dialog>
  );
}
