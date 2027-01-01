# Native automation integration

The preinstalled dependency tree differed from the checkout lockfile. Test discovery failed before reaching
the browser because WebDriver was absent. Checking the installed versions and using the locked install before
a full type check avoids spending the heap budget on stale dependencies. A workspace npm cache also avoids
writes to the read-only home directory.

The review workflow list changed when the owned download tests were integrated. Enumerating the actual push
filters and checking run and job IDs by commit avoids counting a skipped conditional job or another branch's
evidence. The same browser checks can compare the retained source archive, CI package and post-run files without
another compilation. These observations imply no change to permissions, agent routing or quality baselines.
