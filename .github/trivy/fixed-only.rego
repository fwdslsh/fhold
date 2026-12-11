# Gate only findings that have a released fix, like trivy --ignore-unfixed.
package trivy

import rego.v1

default ignore := false

ignore if input.Status != "fixed"
