"""Makes the Parquet and Arrow files of the loader tests with the tools people use.

    pip install pyarrow duckdb polars
    python make.py
"""

import datetime as dt
from decimal import Decimal
from pathlib import Path

import duckdb
import polars as pl
import pyarrow as pa
import pyarrow.feather as feather
import pyarrow.ipc as ipc
import pyarrow.parquet as pq

HERE = Path(__file__).parent
A, B, C = 1234567890123456789, 1234567890123456788, 7

nodes = pa.table({
    "id": pa.array([A, B, C], pa.int64()),
    "label": pa.array(["Siti ✓", "Joko", None]),
    "followers": pa.array([10, None, 30], pa.int64()),
    "score": pa.array([0.5, 1.25, None], pa.float64()),
    "verified": pa.array([True, False, None]),
    "joined": pa.array([dt.date(2026, 1, 2), None, dt.date(2026, 3, 4)], pa.date32()),
    "seen": pa.array([dt.datetime(2026, 1, 2, 3, 4, 5), None, None], pa.timestamp("us")),
    "code": pa.array(["00123", "7", ""]),
    "price": pa.array([Decimal("12.50"), None, Decimal("-0.75")], pa.decimal128(10, 2)),
    "group": pa.array(["x", "y", "x"]).dictionary_encode(),
    "profile": pa.array([{"city": "Bogor", "geo": {"lat": -6.6}}, None, {"city": None, "geo": {"lat": 1.0}}]),
    "tags": pa.array([["a", "b"], [], None], pa.list_(pa.string())),
    "friends": pa.array([[A], None, [1, 2]], pa.list_(pa.int64())),
})
links = pa.table({
    "source": pa.array([A, B, C, 99], pa.int64()),
    "target": pa.array([B, C, A, A], pa.int64()),
    "weight": pa.array([1, 2, 3, 4], pa.int32()),
})

pq.write_table(nodes, HERE / "nodes-pyarrow-snappy.parquet", row_group_size=2)
pq.write_table(nodes, HERE / "nodes-pyarrow-gzip-v2.parquet", compression="gzip", data_page_version="2.0")
pl.from_arrow(nodes).write_parquet(HERE / "nodes-polars-zstd.parquet")
deltas = {"id": "DELTA_BINARY_PACKED", "label": "DELTA_BYTE_ARRAY", "code": "DELTA_LENGTH_BYTE_ARRAY", "score": "BYTE_STREAM_SPLIT", "verified": "RLE",
          "tags.list.element": "DELTA_BYTE_ARRAY", "friends.list.element": "DELTA_BINARY_PACKED"}
pq.write_table(nodes, HERE / "nodes-pyarrow-delta.parquet", compression="none", use_dictionary=False, column_encoding=deltas)
pq.write_table(links, HERE / "links-pyarrow-plain.parquet", compression="none", use_dictionary=False)
db = duckdb.connect()
db.execute(f"COPY (SELECT * FROM nodes) TO '{(HERE / 'nodes-duckdb.parquet').as_posix()}' (FORMAT parquet)")

for name, options in {"nodes-pyarrow": None, "nodes-pyarrow-zstd": ipc.IpcWriteOptions(compression="zstd")}.items():
    with ipc.new_file(HERE / f"{name}.arrow", nodes.schema, options=options) as file:
        file.write_table(nodes, max_chunksize=2)
with ipc.new_stream(HERE / "links-pyarrow.arrows", links.schema) as stream:
    stream.write_table(links)
feather.write_feather(nodes, HERE / "nodes-pyarrow-lz4.feather")
pl.from_arrow(nodes).write_ipc(HERE / "nodes-polars.arrow", compression="uncompressed")
