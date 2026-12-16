# Nested field count model based on the diffcyt observation-level random effects workflow.
meta <- inputs$analysis[[]]
cols <- c(params[["niche-column"]], params[["field-column"]], params[["donor-column"]], params[["condition-column"]])
if (!all(cols %in% names(meta)) || anyDuplicated(cols)) stop("Select four distinct metadata columns.")
data <- meta[cols]
names(data) <- c("niche", "field", "donor", "condition")
data[] <- lapply(data, as.character)
if (any(vapply(data, function(x) anyNA(x) || any(!nzchar(trimws(x))), logical(1)))) stop("Missing field annotations.")
arms <- c(params[["reference"]], params[["test"]])
if (anyDuplicated(arms) || !setequal(data$condition, arms)) stop("Expected exactly two specified conditions.")
fields <- unique(data[c("field", "donor", "condition")])
if (anyDuplicated(fields$field)) stop("Field IDs must be globally unique to one donor and condition.")
counts <- table(data$field, data$niche)
if (ncol(counts) < 2 || any(rowSums(counts) < params[["min-cells"]])) stop("Insufficient niche or field coverage.")
fields <- fields[match(rownames(counts), fields$field), ]
fields$cells <- as.numeric(rowSums(counts))
target <- params[["target"]]
if (!target %in% colnames(counts)) stop("Select a measured niche.")
if (nrow(fields)>1000) stop("Use at most 1000 fields.")
fields$events <- as.numeric(counts[,target])
fields$others <- fields$cells-fields$events
fields$treated <- as.integer(fields$condition==arms[2])
layout <- table(fields$donor,fields$condition)
if (params[["design"]]=="paired") {
  if (nrow(layout)<8 || any(layout<2)) stop("Use at least eight donors with two fields in each condition per donor.")
} else if (any(rowSums(layout>0)!=1) || min(colSums(layout>0))<6 || min(rowSums(layout))<2)
  stop("Use six independent donors per arm with multiple fields and one condition per donor.")
if (any(tapply(fields$events>0 & fields$others>0,fields$condition,sum)<4))
  stop("Need at least four mixed fields per arm.")
fit <- lme4::glmer(cbind(events,others) ~ treated + (1|donor) + (1|field),fields,
                   family=stats::binomial(),control=lme4::glmerControl(optimizer="bobyqa"))
if (lme4::isSingular(fit) || length(fit@optinfo$conv$lme4$messages) || fit@optinfo$conv$opt!=0)
  stop("Singular or unconverged model. Review donor and field replication.")
estimate <- summary(fit)$coefficients["treated",]
limits <- exp(estimate[1]+c(-1,1)*stats::qnorm(.975)*estimate[2])
odds <- exp(unname(estimate[1]))
if (any(!is.finite(c(estimate,limits,odds)))) stop("Nonfinite estimates.")
write_output("fields",fields)
write_output("contrast",data.frame(target=target,reference=arms[1],test=arms[2],odds_ratio=odds,
                                  lower=limits[1],upper=limits[2],wald_p=unname(estimate[4])))
write_output("summary",list(n_donors=nrow(layout),n_fields=nrow(fields),odds_ratio=odds,p_value=unname(estimate[4])))
