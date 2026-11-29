"""Writes python-docx-report.docx, the Work editor round-trip fixture.

It is the kind of file an assistant makes with the Hermes microsoft-office skill: headings,
styled runs, lists, a table and a hyperlink, all through python-docx.

    python -m venv venv && venv/bin/pip install python-docx==1.2.0
    venv/bin/python make_python_docx_report.py
"""

import pathlib

from docx import Document
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn


def add_hyperlink(paragraph, url, text):
    rel = paragraph.part.relate_to(url, RELATIONSHIP_TYPE.HYPERLINK, is_external=True)
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), rel)
    run = OxmlElement("w:r")
    text_element = OxmlElement("w:t")
    text_element.text = text
    run.append(text_element)
    link.append(run)
    paragraph._p.append(link)


doc = Document()
doc.core_properties.author = "Atum Work"
doc.add_heading("Quarterly Report", level=1)
intro = doc.add_paragraph("Revenue grew in every region. ")
intro.add_run("Bold claim.").bold = True
intro.add_run(" ")
intro.add_run("Italic aside.").italic = True
doc.add_heading("Highlights", level=2)
doc.add_paragraph("North led the quarter", style="List Bullet")
doc.add_paragraph("South recovered", style="List Bullet")
doc.add_paragraph("Hire two engineers", style="List Number")
table = doc.add_table(rows=2, cols=2)
table.style = "Table Grid"
table.cell(0, 0).text = "Region"
table.cell(0, 1).text = "Revenue"
table.cell(1, 0).text = "North"
table.cell(1, 1).text = "120"
sources = doc.add_paragraph("Sources: ")
add_hyperlink(sources, "https://example.com/report", "example.com/report")
doc.save(pathlib.Path(__file__).with_name("python-docx-report.docx"))
