import os
from pathlib import Path
from dotenv import load_dotenv
from pypdf import PdfReader
from ollama import Client
from supabase import create_client

load_dotenv()

DATA_DIR = Path("data/legal_metrology_2011")
CHUNK_SIZE = 900
CHUNK_OVERLAP = 150

ollama_client = Client(host=os.getenv("OLLAMA_HOST", "http://localhost:11434"))
EMBED_MODEL = os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text")
supabase = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_KEY"])


def chunk_text(text: str, size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP) -> list[str]:
    cleaned = " ".join(text.split())
    if not cleaned:
        return []
    chunks = []
    start = 0
    while start < len(cleaned):
        end = start + size
        chunks.append(cleaned[start:end])
        start += size - overlap
    return chunks


def ingest_pdfs() -> None:
    pdf_files = sorted(DATA_DIR.glob("*.pdf"))
    if not pdf_files:
        print(f"No PDFs found in {DATA_DIR}. Add Legal Metrology PDFs and re-run.")
        return

    for pdf_path in pdf_files:
        print(f"Processing {pdf_path.name}...")
        reader = PdfReader(str(pdf_path))
        rows_to_insert = []

        for page_idx, page in enumerate(reader.pages, start=1):
            page_text = page.extract_text() or ""
            for chunk in chunk_text(page_text):
                rows_to_insert.append({
                    "source_file": pdf_path.name,
                    "page_number": page_idx,
                    "content": chunk,
                    "metadata": {"source": pdf_path.name, "page": page_idx},
                })

        # Embed and insert in batches of 20
        batch_size = 20
        for i in range(0, len(rows_to_insert), batch_size):
            batch = rows_to_insert[i : i + batch_size]
            texts = [row["content"] for row in batch]
            embed_resp = ollama_client.embed(model=EMBED_MODEL, input=texts)
            for row, vec in zip(batch, embed_resp["embeddings"]):
                row["embedding"] = vec
            supabase.table("legal_rules").insert(batch).execute()
            print(f"  Inserted {min(i + batch_size, len(rows_to_insert))}/{len(rows_to_insert)} chunks")

    print("Ingestion complete.")


if __name__ == "__main__":
    ingest_pdfs()