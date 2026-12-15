// GNU parallel's options, from options_completion_hash in GNU parallel
// 20231122, with every alias: names that take a value (v), an optional
// value (o), an optional number (n), or none (f).
const table = {
  v: "arg-file arg-file-sep arg-sep argfile argfilesep argsep basefile basenameextensionreplace basenamereplace bf bin block block-size block-timeout blocksize blocktimeout bner bnr bt col-sep colsep ctag-string ctagstring debug delay delimiter dirnamereplace dnr env er extensionreplace filter group-by groupby header id jl joblog jobs linkinputsource load max-args max-chars max-procs max-replace-args maxargs maxchars maxprocs maxreplaceargs memfree memsuspend nice parens process-slot-var processslotvar profile recend recstart res result results retries return rpl rsync-opts rsyncopts semaphore-name semaphore-timeout semaphorename semaphoretimeout seqreplace shard shell-completion shellcompletion slf slotreplace sql sql-and-worker sql-master sql-worker sqlandworker sqlmaster sqlworker ssh ssh-delay sshdelay sshlogin sshloginfile st tag-string tagstring tempdir template term-seq termseq tf timeout tmpdir tmpl total total-jobs totaljobs transfer-file transfer-files transferfile transferfiles trc wd work-dir workdir xapplyinputsource",
  o: "eof replace",
  n: "max-lines maxlines",
  f: "bar bg bibtex cat citation cleanup color color-failed colorfailed colour colour-failed colourfailed compress compress-program controlmaster csv ctag ctrl-c ctrlc decompress-program dr dry-run dryrun embed eta exit fg fifo files files0 filter-host filter-hosts filterhosts gnu group hashbang help hgrp hostgroup hostgroups hostgrp interactive keep-order keeporder latest-line latestline lb line-buffer line-buffered linebuffer linebuffered link ll max-line-length-allowed maxlinelengthallowed nn no-ctrl-c no-ctrlc no-k no-keep-order no-notice no-run-if-empty noctrlc nok nokeeporder nonall nonotice norunifempty noswap null number-of-cores number-of-cpus number-of-sockets number-of-threads numberofcores numberofcpus numberofsockets numberofthreads onall open-tty output-as-files output-as-files0 outputasfiles outputasfiles0 pipe pipe-part pipepart plus progress quote record-env recordenv regex regexp remove-rec-sep removerecsep resume resume-failed resumefailed retry-failed retryfailed round round-robin roundrobin rrs semaphore shebang shell-quote shell_quote shellquote show-limits showlimits shuf silent skip-first-line skipfirstline spreadstdin tag tee tmux tmux-pane tmuxpane tollef transfer tty ungroup use-compress-program use-cores-instead-of-threads use-cpus-instead-of-cores use-decompress-program use-sockets-instead-of-threads usecoresinsteadofthreads usecpusinsteadofcores usesocketsinsteadofthreads verbose version wait will-cite willcite xapply xargs",
};
export const parallelLongs = Object.fromEntries(
  Object.entries(table).flatMap(([kind, names]) =>
    names.split(" ").map((name) => [name, kind]),
  ),
);
export const parallelShorts = {
  valued: "BCDEHIJLNPSUWadjns",
  optional: "eil",
  numeric: "l",
  flags: "0MTVXYghkmopqrtuvx",
};
